const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const readline = require('readline');
const { loadConfig } = require('./scanner');
const { writeJsonAtomic } = require('./atomic-json');

const DEFAULT_MAX_HISTORY_ENTRIES = 100;
const LIST_DEFAULT = 15;
const TRUNCATE_LIST = 96;

const HISTORY_MD_TABLE_HEADER = `# scopelint — submitted prompt history

| Time | Branch | Agent | Files | Tokens | Prompt |
| --- | --- | --- | ---: | ---: | --- |
`;

function scopelintDir(cwd) {
  return path.join(cwd, '.scopelint');
}

function historyJsonlPath(cwd) {
  return path.join(scopelintDir(cwd), 'history.jsonl');
}

function historyMdPath(cwd) {
  return path.join(scopelintDir(cwd), 'history.md');
}

function ensureInitialHistoryMarkdown(cwd) {
  const mdPath = historyMdPath(cwd);
  if (fs.existsSync(mdPath)) return;
  fs.mkdirSync(scopelintDir(cwd), { recursive: true });
  fs.writeFileSync(mdPath, HISTORY_MD_TABLE_HEADER);
}

function activeSessionPath(cwd) {
  return path.join(scopelintDir(cwd), 'active-session.json');
}

function getHistorySettings(cwd) {
  const config = loadConfig(cwd);
  const history = config.history || {};
  const maxEntries = Number(history.maxEntries);
  return {
    maxEntries:
      Number.isFinite(maxEntries) && maxEntries > 0
        ? Math.floor(maxEntries)
        : DEFAULT_MAX_HISTORY_ENTRIES,
  };
}

function getGitBranch(cwd) {
  try {
    return execSync('git rev-parse --abbrev-ref HEAD', {
      cwd,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

function makeEntryId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function detectSource(payload) {
  const s = (payload.source || payload.agent || '').toString().toLowerCase();
  if (s.includes('claude')) return 'claude';
  if (s.includes('cursor')) return 'cursor';
  if (payload.tool_name || payload.tool_input) return 'claude';
  return 'cursor';
}

function extractPrompt(payload) {
  const candidates = [
    payload.prompt,
    payload.user_message,
    payload.message,
    payload.text,
    payload.content,
    payload.input,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

function getConversationId(payload) {
  return (
    payload.conversation_id ||
    payload.session_id ||
    payload.sessionId ||
    null
  );
}

function loadActiveSession(cwd) {
  const p = activeSessionPath(cwd);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function writeActiveSession(cwd, session) {
  writeJsonAtomic(activeSessionPath(cwd), session);
}

function clearActiveSession(cwd) {
  const p = activeSessionPath(cwd);
  if (fs.existsSync(p)) {
    try {
      fs.unlinkSync(p);
    } catch {
      /* fail-open */
    }
  }
}

function readHistoryEntries(cwd) {
  const p = historyJsonlPath(cwd);
  if (!fs.existsSync(p)) return [];
  const out = [];
  for (const line of fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)) {
    try {
      out.push(JSON.parse(line));
    } catch {
      /* skip */
    }
  }
  return out;
}

function appendHistoryEntry(cwd, entry) {
  fs.mkdirSync(scopelintDir(cwd), { recursive: true });
  fs.appendFileSync(historyJsonlPath(cwd), JSON.stringify(entry) + '\n');
}

function pruneHistory(cwd) {
  const { maxEntries } = getHistorySettings(cwd);
  const p = historyJsonlPath(cwd);
  if (!fs.existsSync(p)) return;
  const lines = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean);
  if (lines.length <= maxEntries) return;
  const kept = lines.slice(lines.length - maxEntries);
  writeJsonAtomic(p, kept.join('\n') + '\n');
}

function truncateText(text, maxLen) {
  if (!text || text.length <= maxLen) return text || '';
  return text.slice(0, maxLen - 1) + '…';
}

function formatTokensShort(tokens) {
  const n = Number(tokens) || 0;
  if (n >= 1000) return `~${(n / 1000).toFixed(1).replace(/\.0$/, '')}k tokens`;
  return `~${n.toLocaleString('en-US')} tokens`;
}

function formatHistoryTimestamp(iso) {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${day} ${h}:${mi}`;
}

function sanitizeTableCell(text) {
  return String(text || '')
    .replace(/\r\n/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatTokensTable(tokens) {
  const n = Number(tokens) || 0;
  if (n >= 1000) return `~${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `~${n.toLocaleString('en-US')}`;
}

function renderHistoryMarkdown(cwd) {
  const entries = [...readHistoryEntries(cwd)].reverse();
  const md = ['# scopelint — submitted prompt history', ''];
  if (!entries.length) {
    md.push('_No submitted agent prompts recorded yet. Hooks must be enabled via `scopelint init`._');
    md.push('');
  } else {
    md.push('| Time | Branch | Agent | Files | Tokens | Prompt |');
    md.push('| --- | --- | --- | ---: | ---: | --- |');
    for (const e of entries) {
      const row = [
        formatHistoryTimestamp(e.timestamp),
        sanitizeTableCell(e.branch || 'unknown'),
        sanitizeTableCell(e.source || 'agent'),
        String((e.filesRead || []).length),
        formatTokensTable(e.tokensUsed),
        sanitizeTableCell(e.prompt || '(empty)'),
      ];
      md.push(`| ${row.join(' | ')} |`);
    }
    md.push('');
  }
  fs.mkdirSync(scopelintDir(cwd), { recursive: true });
  fs.writeFileSync(historyMdPath(cwd), md.join('\n'));
}

function hookSubmit(cwd, payload) {
  const prompt = extractPrompt(payload);
  if (!prompt) {
    process.stdout.write('{}\n');
    return;
  }
  const session = {
    id: makeEntryId(),
    timestamp: new Date().toISOString(),
    branch: getGitBranch(cwd),
    source: detectSource(payload),
    prompt,
    filesRead: [],
    fileTokens: {},
    tokensUsed: 0,
    conversation_id: getConversationId(payload),
  };
  writeActiveSession(cwd, session);
  process.stdout.write('{}\n');
}

function recordFileRead(cwd, filePath, tokens, payload) {
  if (!filePath) return;
  const active = loadActiveSession(cwd);
  if (!active) return;

  const convId = getConversationId(payload);
  if (active.conversation_id && convId && active.conversation_id !== convId) return;

  active.fileTokens = active.fileTokens || {};
  const prev = active.fileTokens[filePath] || 0;
  active.fileTokens[filePath] = Math.max(prev, tokens || 0);
  active.filesRead = Object.keys(active.fileTokens);
  active.tokensUsed = Object.values(active.fileTokens).reduce((s, t) => s + t, 0);
  writeActiveSession(cwd, active);
}

function finalizeHistory(cwd, payload) {
  const active = loadActiveSession(cwd);
  if (!active) return;

  const filesRead = active.filesRead || Object.keys(active.fileTokens || {});
  const tokensUsed = active.tokensUsed || 0;

  const entry = {
    id: active.id,
    timestamp: active.timestamp || new Date().toISOString(),
    branch: active.branch || getGitBranch(cwd),
    source: active.source || detectSource(payload),
    prompt: active.prompt || '',
    filesRead,
    tokensUsed,
  };

  appendHistoryEntry(cwd, entry);
  pruneHistory(cwd);
  renderHistoryMarkdown(cwd);
  clearActiveSession(cwd);
  try {
    require('./recorder').pruneSessionFiles(cwd);
  } catch {
    /* fail-open */
  }
}

function copyToClipboard(text) {
  const platform = process.platform;
  try {
    if (platform === 'darwin') {
      spawnSync('pbcopy', { input: text });
      return true;
    }
    if (platform === 'win32') {
      spawnSync('clip', { input: text, shell: true });
      return true;
    }
    if (spawnSync('which', ['xclip']).status === 0) {
      spawnSync('xclip', ['-selection', 'clipboard'], { input: text });
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function entriesNewestFirst(cwd) {
  return readHistoryEntries(cwd).reverse();
}

function printHistoryList(entries, label) {
  if (!entries.length) {
    process.stdout.write('No history entries yet. Submit a prompt via a hooked agent (after `scopelint init`).\n');
    return;
  }
  if (label) process.stdout.write(`${label}\n\n`);
  entries.forEach((e, i) => {
    const n = (e.filesRead || []).length;
    process.stdout.write(
      `  [${i + 1}] ${formatHistoryTimestamp(e.timestamp)} · ${e.branch || 'unknown'} · ${n} files (${formatTokensShort(e.tokensUsed)})\n`
    );
    process.stdout.write(`      Prompt:   ${truncateText(e.prompt || '', TRUNCATE_LIST)}\n\n`);
  });
}

function searchHistory(entries, query) {
  const q = query.toLowerCase();
  return entries.filter((e) => {
    const prompt = (e.prompt || '').toLowerCase();
    const files = (e.filesRead || []).join(' ').toLowerCase();
    const branch = (e.branch || '').toLowerCase();
    return prompt.includes(q) || files.includes(q) || branch.includes(q);
  });
}

function askYesNo(question) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      resolve(false);
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on('SIGINT', () => {
      rl.close();
      process.stdout.write('\nSkipped.\n');
      process.exit(0);
    });
    rl.question(question, (answer) => {
      rl.close();
      const t = (answer || '').trim().toLowerCase();
      resolve(t === 'y' || t === 'yes');
    });
  });
}

async function showHistoryDetail(cwd, index) {
  const entries = entriesNewestFirst(cwd);
  if (index < 1 || index > entries.length) {
    process.stderr.write(`No history entry [${index}].\n`);
    process.exit(1);
  }
  const e = entries[index - 1];
  process.stdout.write(`\n# History [${index}]\n\n`);
  process.stdout.write(`Time:     ${e.timestamp}\n`);
  process.stdout.write(`Branch:   ${e.branch || 'unknown'}\n`);
  process.stdout.write(`Source:   ${e.source || 'agent'}\n`);
  process.stdout.write(`Files:    ${(e.filesRead || []).length}\n`);
  process.stdout.write(`Tokens:   ${e.tokensUsed || 0}\n\n`);
  process.stdout.write('## Prompt\n\n');
  process.stdout.write(`${e.prompt || '(empty)'}\n\n`);
  process.stdout.write('## Files touched\n\n');
  for (const f of e.filesRead || []) {
    process.stdout.write(`- ${f}\n`);
  }
  if (!(e.filesRead || []).length) process.stdout.write('(none recorded)\n');
  process.stdout.write('\n');

  const yes = await askYesNo('Copy prompt to clipboard? [y/N]: ');
  if (yes && e.prompt) {
    if (copyToClipboard(e.prompt)) process.stdout.write('✓ Copied prompt to clipboard.\n');
    else process.stdout.write('(clipboard copy failed)\n');
  }
}

function runHistory(argv, cwd = process.cwd()) {
  const arg = (argv[0] || '').trim();
  const all = entriesNewestFirst(cwd);

  if (!arg) {
    printHistoryList(all.slice(0, LIST_DEFAULT), `Last ${Math.min(LIST_DEFAULT, all.length)} submitted prompts`);
    return;
  }

  if (/^\d+$/.test(arg)) {
    showHistoryDetail(cwd, parseInt(arg, 10)).catch(() => process.exit(0));
    return;
  }

  const matches = searchHistory(all, arg);
  printHistoryList(matches, `Matches for "${arg}" (${matches.length})`);
}

module.exports = {
  hookSubmit,
  recordFileRead,
  finalizeHistory,
  runHistory,
  getHistorySettings,
  pruneHistory,
  renderHistoryMarkdown,
  readHistoryEntries,
  ensureInitialHistoryMarkdown,
  HISTORY_MD_TABLE_HEADER,
};