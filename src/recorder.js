const fs = require('fs');
const path = require('path');
const { scanWorkspace, loadConfig } = require('./scanner');
const { writeJsonAtomic } = require('./atomic-json');
const { recordFileRead, finalizeHistory } = require('./history');

const DEFAULT_MAX_SESSIONS = 30;
const DEFAULT_MAX_REPORT_FILES = 50;

const NOISY_DIR_RE = /(^|\/)(tests?|test|ui|__tests__|fixtures|snapshots)(\/|$)/i;
const FALLBACK_WINDOW_MS = 10 * 60 * 1000;

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(chunks.join('')));
    process.stdin.resume();
  });
}

function parseHookPayload(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return null;
  }
}

function getSessionId(payload, mode) {
  if (mode === 'read') {
    return (
      payload.conversation_id ||
      payload.session_id ||
      payload.sessionId ||
      'default'
    );
  }
  return (
    payload.conversation_id ||
    payload.session_id ||
    payload.sessionId ||
    'default'
  );
}

function getFilePathFromRead(payload) {
  if (payload.file_path) return payload.file_path;
  if (payload.path) return payload.path;
  const tool = payload.tool_input || payload.toolInput;
  if (tool) {
    return tool.file_path || tool.path || tool.filePath;
  }
  return null;
}

function estimateTokensFromContent(content) {
  if (typeof content === 'string') return Math.ceil(Buffer.byteLength(content, 'utf8') / 4);
  return 0;
}

function estimateTokensFromDisk(filePath) {
  try {
    const st = fs.statSync(filePath);
    return Math.ceil(st.size / 4);
  } catch {
    return 0;
  }
}

function getReportSettings(cwd) {
  const config = loadConfig(cwd);
  const report = config.report || {};
  const maxSessions = Number(report.maxSessions);
  const maxFiles = Number(report.maxFiles);
  return {
    maxSessions:
      Number.isFinite(maxSessions) && maxSessions > 0
        ? Math.floor(maxSessions)
        : DEFAULT_MAX_SESSIONS,
    maxFiles:
      Number.isFinite(maxFiles) && maxFiles > 0 ? Math.floor(maxFiles) : DEFAULT_MAX_REPORT_FILES,
  };
}

function pruneSessionFiles(cwd) {
  const { maxSessions } = getReportSettings(cwd);
  const dir = path.join(cwd, '.scopelint', 'sessions');
  if (!fs.existsSync(dir)) return;

  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => {
      const full = path.join(dir, f);
      let mtime = 0;
      try {
        mtime = fs.statSync(full).mtimeMs;
      } catch {
        /* skip */
      }
      return { path: full, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);

  for (const file of files.slice(maxSessions)) {
    try {
      fs.unlinkSync(file.path);
    } catch {
      /* fail-open */
    }
  }
}

function ensureSessionDir(cwd) {
  const dir = path.join(cwd, '.scopelint', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function appendReadLog(cwd, sessionId, entry) {
  const dir = ensureSessionDir(cwd);
  const safeId = String(sessionId).replace(/[^\w.-]/g, '_');
  const file = path.join(dir, `${safeId}.jsonl`);
  fs.appendFileSync(file, JSON.stringify(entry) + '\n');
  pruneSessionFiles(cwd);
  return file;
}

function hookRead(cwd, payload) {
  const filePath = getFilePathFromRead(payload);
  if (!filePath) {
    process.stdout.write(JSON.stringify({ permission: 'allow' }) + '\n');
    return;
  }

  let tokens = 0;
  if (payload.content != null) {
    tokens = estimateTokensFromContent(payload.content);
  } else {
    const resolved = path.isAbsolute(filePath) ? filePath : path.join(cwd, filePath);
    tokens = estimateTokensFromDisk(resolved);
  }

  const sessionId = getSessionId(payload, 'read');
  appendReadLog(cwd, sessionId, {
    timestamp: new Date().toISOString(),
    file_path: filePath,
    tokens,
  });

  recordFileRead(cwd, filePath, tokens, payload);

  process.stdout.write(JSON.stringify({ permission: 'allow' }) + '\n');
}

function readJsonl(logPath) {
  if (!fs.existsSync(logPath)) return [];
  const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
  const out = [];
  for (const line of lines) {
    try {
      out.push(JSON.parse(line));
    } catch {
      /* skip */
    }
  }
  return out;
}

function dedupeEntries(entries) {
  const seen = new Map();
  for (const e of entries) {
    const key = e.file_path;
    if (!key) continue;
    if (!seen.has(key) || (e.tokens || 0) > (seen.get(key).tokens || 0)) {
      seen.set(key, e);
    }
  }
  return [...seen.values()];
}

function loadSessionEntries(cwd, sessionId) {
  const safeId = String(sessionId).replace(/[^\w.-]/g, '_');
  const logPath = path.join(cwd, '.scopelint', 'sessions', `${safeId}.jsonl`);
  let entries = readJsonl(logPath);

  if (entries.length === 0) {
    const sessDir = path.join(cwd, '.scopelint', 'sessions');
    if (fs.existsSync(sessDir)) {
      const jsonlFiles = fs
        .readdirSync(sessDir)
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => path.join(sessDir, f));
      let best = [];
      let bestMtime = 0;
      for (const f of jsonlFiles) {
        const e = readJsonl(f);
        const mtime = fs.statSync(f).mtimeMs;
        if (e.length > best.length || (e.length === best.length && mtime > bestMtime)) {
          best = e;
          bestMtime = mtime;
        }
      }
      entries = best;
    }
  }
  return dedupeEntries(entries);
}

function hasHookSessionLogs(cwd) {
  const sessDir = path.join(cwd, '.scopelint', 'sessions');
  if (!fs.existsSync(sessDir)) return false;
  return fs.readdirSync(sessDir).some((f) => {
    if (!f.endsWith('.jsonl')) return false;
    return readJsonl(path.join(sessDir, f)).length > 0;
  });
}

function collectFilesystemFallback(cwd) {
  const cutoff = Date.now() - FALLBACK_WINDOW_MS;
  const scan = scanWorkspace(cwd);
  const entries = [];

  for (const f of scan.files) {
    let st;
    try {
      st = fs.statSync(f.fullPath);
    } catch {
      continue;
    }
    if (st.mtimeMs >= cutoff || st.atimeMs >= cutoff) {
      entries.push({
        file_path: f.path,
        tokens: f.tokens,
        source: 'filesystem',
      });
    }
  }

  return entries;
}

function buildLastRunMarkdown(options) {
  const {
    sessionId = 'n/a',
    entries,
    fallback = false,
    maxReportFiles = DEFAULT_MAX_REPORT_FILES,
  } = options;

  const unique = dedupeEntries(entries);
  const totalFiles = unique.length;
  const totalTokens = unique.reduce((s, e) => s + (e.tokens || 0), 0);

  const noisy = unique.filter((e) => NOISY_DIR_RE.test(e.file_path || ''));
  const outOfScope = [...new Set(noisy.map((e) => e.file_path))];

  const title = fallback
    ? '# scopelint Flight Recorder — last run (Filesystem Fallback Mode)'
    : '# scopelint Flight Recorder — last run';

  const md = [];
  md.push(title);
  md.push('');
  md.push(`- **Session**: \`${sessionId}\``);
  md.push(`- **Recorded at**: ${new Date().toISOString()}`);
  if (fallback) {
    md.push(
      `- **Mode**: Filesystem fallback (last ${FALLBACK_WINDOW_MS / 60000} min \`mtime\` / \`atime\`, respect \`.scopelint.json\` ignore rules)`
    );
  }
  md.push(`- **Unique files read**: ${totalFiles}`);
  md.push(`- **Estimated tokens**: ~${totalTokens.toLocaleString('en-US')}`);
  md.push('');

  if (fallback && totalFiles === 0) {
    md.push('No recent file activity detected. Run agents in this repo or enable hooks, then try again.');
    md.push('');
    return md.join('\n');
  }

  if (outOfScope.length) {
    md.push('## Possibly noisy / out-of-scope paths');
    for (const p of outOfScope.slice(0, 20)) {
      md.push(`- \`${p}\``);
    }
    if (outOfScope.length > 20) md.push(`- … and ${outOfScope.length - 20} more`);
    md.push('');
  }

  md.push('## Files (deduplicated)');
  const sorted = [...unique].sort((a, b) => (b.tokens || 0) - (a.tokens || 0));
  const shown = sorted.slice(0, maxReportFiles);
  const rest = sorted.slice(maxReportFiles);
  for (const e of shown) {
    const tag = e.source ? ` [${e.source}]` : '';
    md.push(`- \`${e.file_path}\` (~${(e.tokens || 0).toLocaleString('en-US')} tokens)${tag}`);
  }
  if (rest.length > 0) {
    const restTokens = rest.reduce((s, e) => s + (e.tokens || 0), 0);
    md.push(
      `- … and ${rest.length} more files (~${restTokens.toLocaleString('en-US')} tokens)`
    );
  }
  md.push('');

  return md.join('\n');
}

function writeLastRun(cwd, markdown) {
  const outDir = path.join(cwd, '.scopelint');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'last-run.md');
  fs.writeFileSync(outPath, markdown);
  return outPath;
}

function generateReport(cwd, sessionId = 'report') {
  let fallback = !hasHookSessionLogs(cwd);
  let entries;

  if (fallback) {
    entries = collectFilesystemFallback(cwd);
  } else {
    entries = loadSessionEntries(cwd, sessionId);
    if (entries.length === 0) {
      fallback = true;
      entries = collectFilesystemFallback(cwd);
    }
  }

  const reportSettings = getReportSettings(cwd);
  const markdown = buildLastRunMarkdown({
    sessionId: fallback ? 'filesystem-fallback' : sessionId,
    entries,
    fallback,
    maxReportFiles: reportSettings.maxFiles,
  });
  writeLastRun(cwd, markdown);
  return markdown;
}

function hookStop(cwd, payload) {
  const sessionId = getSessionId(payload, 'stop');
  let fallback = !hasHookSessionLogs(cwd);
  let entries;

  if (fallback) {
    entries = collectFilesystemFallback(cwd);
  } else {
    entries = loadSessionEntries(cwd, sessionId);
    if (entries.length === 0) {
      fallback = true;
      entries = collectFilesystemFallback(cwd);
    }
  }

  const reportSettings = getReportSettings(cwd);
  const markdown = buildLastRunMarkdown({
    sessionId: fallback ? 'filesystem-fallback' : sessionId,
    entries,
    fallback,
    maxReportFiles: reportSettings.maxFiles,
  });
  writeLastRun(cwd, markdown);
  finalizeHistory(cwd, payload);
  process.stdout.write('{}\n');
}

function runReport(cwd = process.cwd()) {
  process.stdout.write(generateReport(cwd));
}

async function runRecorder(mode, cwd) {
  const workDir = cwd || process.cwd();
  try {
    const raw = await readStdin();
    const payload = parseHookPayload(raw);
    if (!payload) {
      if (mode === 'read') process.stdout.write(JSON.stringify({ permission: 'allow' }) + '\n');
      else if (mode === 'submit') process.stdout.write('{}\n');
      else process.stdout.write('{}\n');
      process.exit(0);
      return;
    }
    if (mode === 'read') hookRead(workDir, payload);
    else if (mode === 'stop') hookStop(workDir, payload);
    else if (mode === 'submit') {
      const { hookSubmit } = require('./history');
      hookSubmit(workDir, payload);
    } else process.exit(0);
  } catch {
    if (mode === 'read') process.stdout.write(JSON.stringify({ permission: 'allow' }) + '\n');
    else process.stdout.write('{}\n');
  }
  process.exit(0);
}

module.exports = {
  runRecorder,
  runReport,
  hookRead,
  hookStop,
  generateReport,
  collectFilesystemFallback,
  getReportSettings,
  pruneSessionFiles,
  writeJsonAtomic,
};