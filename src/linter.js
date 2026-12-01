const { spawnSync } = require('child_process');
const readline = require('readline');
const {
  scanWorkspace,
  tokenSavingsPercent,
  rankDomains,
  domainPathForPrompt,
  countScannableSubfolderDomains,
} = require('./scanner');

const AT_FILE_RE = /@([\w./\-]+)/g;

const SECURITY_ANGLES = [
  {
    tag: 'auth, sessions, secrets',
    shortcut: 'Auth & secrets',
    focusPhrase: 'authentication, sessions, secrets, and credential handling',
    build: (at) => `Audit ${at} for authentication, sessions, secrets, and credential handling`,
  },
  {
    tag: 'input validation, injection, XSS',
    shortcut: 'Input validation & XSS',
    focusPhrase: 'input validation, injection, and XSS',
    build: (at) => `Audit ${at} for input validation, injection, and XSS`,
  },
  {
    tag: 'permissions, client-side exposure',
    shortcut: 'Permissions & data exposure',
    focusPhrase: 'authorization, permissions, and client-side data exposure',
    build: (at) => `Audit ${at} for authorization, permissions, and client-side data exposure`,
  },
];

const REFACTOR_ANGLES = [
  {
    tag: 'readability & naming',
    shortcut: 'Readability & naming',
    focusPhrase: 'readability and naming without changing behavior',
    build: (at) => `Refactor ${at} for readability and naming without changing behavior`,
  },
  {
    tag: 'dead code & duplication',
    shortcut: 'Dead code & duplication',
    focusPhrase: 'removing dead code and duplication while keeping behavior identical',
    build: (at) => `Refactor ${at} to remove dead code and duplication; keep behavior identical`,
  },
  {
    tag: 'API shape consistency',
    shortcut: 'API consistency',
    focusPhrase: 'consistent APIs and module boundaries',
    build: (at) => `Refactor ${at} for consistent APIs and module boundaries`,
  },
];

const BUG_ANGLES = [
  {
    tag: 'root cause & minimal fix',
    shortcut: 'Root cause & minimal fix',
    focusPhrase: 'root cause analysis and a minimal fix',
    build: (at) => `Debug and fix the issue in ${at}; explain root cause and minimal fix`,
  },
  {
    tag: 'errors & edge cases',
    shortcut: 'Errors & edge cases',
    focusPhrase: 'error paths and edge cases',
    build: (at) => `Debug ${at} focusing on error paths and edge cases`,
  },
  {
    tag: 'regression scope',
    shortcut: 'Regression scope',
    focusPhrase: 'fixes without regressions and at-risk test or user flows',
    build: (at) => `Fix ${at} and identify tests or flows at risk of regression`,
  },
];

const PERF_ANGLES = [
  {
    tag: 'hot path / algorithms',
    shortcut: 'Hot path & algorithms',
    focusPhrase: 'hot-path performance with measurable before/after',
    build: (at) => `Optimize ${at} for hot-path performance; propose measurable before/after`,
  },
  {
    tag: 'I/O & caching',
    shortcut: 'I/O & caching',
    focusPhrase: 'I/O, queries, and caching',
    build: (at) => `Optimize ${at} for I/O, queries, and caching`,
  },
  {
    tag: 'load & bundle size',
    shortcut: 'Load & bundle size',
    focusPhrase: 'startup, bundle, and build-time performance',
    build: (at) => `Optimize ${at} for startup, bundle, or build-time performance`,
  },
];

const GENERIC_ANGLES = [
  {
    tag: 'primary surfaces',
    shortcut: 'Primary surfaces',
    focusPhrase: 'primary surfaces only',
    build: (at, label) => `Scope work to ${at} — ${label || 'primary surfaces'}`,
  },
  {
    tag: 'narrow constraints',
    shortcut: 'Narrow constraints',
    focusPhrase: 'tight scope and explicit constraints',
    build: (at, label) => `Work in ${at} with tight scope and explicit constraints (${label || 'task'})`,
  },
  {
    tag: 'exclude noise',
    shortcut: 'Exclude noise',
    focusPhrase: 'scoped work excluding tests, generated files, and unrelated modules',
    build: (at) => `Work in ${at}; exclude tests, generated files, and unrelated modules`,
  },
];

const DEPRIORITIZED_DOMAIN_SEGMENTS = new Set([
  'docs',
  'documentation',
  'assets',
  'public',
  'static',
  'images',
  'media',
  'fixtures',
  'examples',
]);

function getAnglesForRule(rule) {
  const intent = String(rule?.intent || '').toLowerCase();
  const label = rule?.label || '';
  if (/security|audit|vulnerability/.test(intent)) return SECURITY_ANGLES;
  if (/refactor|clean|rewrite/.test(intent)) return REFACTOR_ANGLES;
  if (/bug|fix|error|debug/.test(intent)) return BUG_ANGLES;
  if (/optimize|performance|slow/.test(intent)) return PERF_ANGLES;
  return GENERIC_ANGLES.map((a) => ({
    ...a,
    build: (at) => a.build(at, label),
  }));
}

function extractAtFiles(prompt) {
  const found = [];
  let m;
  const re = new RegExp(AT_FILE_RE.source, 'g');
  while ((m = re.exec(prompt)) !== null) {
    found.push(m[1]);
  }
  return found;
}

function matchRule(prompt, rules) {
  const lower = prompt.toLowerCase();
  for (const rule of rules || []) {
    const parts = String(rule.intent).split('|');
    for (const part of parts) {
      if (lower.includes(part.trim().toLowerCase())) {
        return rule;
      }
    }
    try {
      if (new RegExp(rule.intent, 'i').test(prompt)) return rule;
    } catch {
      /* literal parts only */
    }
  }
  return (rules || [])[0] || null;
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
    if (spawnSync('which', ['xsel']).status === 0) {
      spawnSync('xsel', ['--clipboard', '--input'], { input: text });
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function formatNumber(n) {
  return n.toLocaleString('en-US');
}

function atPathForDomain(domainKey, scan) {
  return `@${domainPathForPrompt(domainKey, scan)}`;
}

function domainPathSegments(domainKey, scan) {
  const p = domainPathForPrompt(domainKey, scan).replace(/\\/g, '/').toLowerCase();
  return p.split('/').filter(Boolean);
}

function isDeprioritizedDomain(domainKey, scan) {
  const segments = domainPathSegments(domainKey, scan);
  const nameSeg = domainKey.replace(/_/g, '/').split('/').pop().toLowerCase();
  if (DEPRIORITIZED_DOMAIN_SEGMENTS.has(nameSeg)) return true;
  return segments.some((s) => DEPRIORITIZED_DOMAIN_SEGMENTS.has(s));
}

function rankDomainsForSuggestions(scan) {
  const ranked = rankDomains(scan);
  return ranked.sort((a, b) => {
    const depA = isDeprioritizedDomain(a.name, scan);
    const depB = isDeprioritizedDomain(b.name, scan);
    if (depA !== depB) return depA ? 1 : -1;
    return b.tokens - a.tokens;
  });
}

function formatFocusQuestion(rule) {
  const angles = getAnglesForRule(rule).slice(0, 3);
  const parts = angles.map((a, i) => `[${i + 1}] ${a.shortcut || a.tag}`);
  return `Specific focus (${parts.join(', ')}, or type custom; Enter to cancel): `;
}

function resolveFocusAnswer(rule, answer) {
  const angles = getAnglesForRule(rule);
  const pick = parseInt(answer.trim(), 10);
  if (!Number.isNaN(pick) && pick >= 1 && pick <= Math.min(3, angles.length)) {
    const angle = angles[pick - 1];
    return angle.focusPhrase || angle.tag;
  }
  return answer.trim();
}

function domainForSuggestionIndex(i, topDomains) {
  if (topDomains.length >= 3) return topDomains[i];
  if (topDomains.length === 2) {
    if (i < 2) return topDomains[i];
    return topDomains[0];
  }
  return topDomains[0];
}

function buildSuggestions(scan, rule, totalTokens) {
  const ranked = rankDomainsForSuggestions(scan);
  const top = ranked.slice(0, 3);
  if (!top.length || !rule) return [];

  const angles = getAnglesForRule(rule);
  const suggestions = [];

  for (let i = 0; i < 3; i++) {
    const domain = domainForSuggestionIndex(i, top);
    const angle = angles[i % angles.length];
    const at = atPathForDomain(domain.name, scan);
    const prompt = angle.build(at);
    suggestions.push({
      domainName: domain.name,
      angleTag: angle.tag,
      fileCount: domain.fileCount,
      tokens: domain.tokens,
      savingsPct: tokenSavingsPercent(domain.tokens, totalTokens),
      prompt,
    });
  }

  return suggestions;
}

function formatTargetFolderQuestion(topDomains, scan) {
  const shortcuts = topDomains
    .slice(0, 3)
    .map((d, i) => `[${i + 1}] ${atPathForDomain(d.name, scan)}`)
    .join(', ');
  if (!shortcuts) {
    return 'Target folder or file (type a path like @src/auth; Enter to cancel): ';
  }
  return `Target folder or file (${shortcuts}, or type a path; Enter to cancel): `;
}

function ruleLeadVerb(rule) {
  const template = rule?.promptTemplate || '';
  const m = template.match(/^(\w+)/);
  if (m) return m[1];
  const label = (rule?.label || 'Work').toLowerCase();
  if (label.includes('security')) return 'Audit';
  if (label.includes('refactor')) return 'Refactor';
  if (label.includes('bug') || label.includes('debug')) return 'Debug';
  if (label.includes('performance') || label.includes('optim')) return 'Optimize';
  return 'Scope';
}

function assembleCustomPrompt(rule, target, focus) {
  const verb = ruleLeadVerb(rule);
  let t = target.trim();
  if (t && !t.startsWith('@')) t = `@${t}`;
  const f = focus.trim();
  if (!f) return `${verb} ${t}`;
  if (f.startsWith('(') && f.endsWith(')')) {
    return `${verb} ${t} for scoped work ${f}`;
  }
  return `${verb} ${t} for ${f}`;
}

function formatPickRange(maxChoice) {
  if (maxChoice <= 1) return '1';
  return `1-${maxChoice}`;
}

function isUserCancel(answer) {
  const t = (answer ?? '').trim().toLowerCase();
  return t === '' || t === 'q' || t === 'quit' || t === 'exit';
}

let skipExitInProgress = false;

function exitSkipped(rl) {
  if (skipExitInProgress) return;
  skipExitInProgress = true;
  try {
    if (rl) rl.close();
  } catch {
    /* already closed */
  }
  process.stdout.write('Skipped.\n');
  process.exit(0);
}

function createInteractiveReadline() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => exitSkipped(rl));
  return rl;
}

function askLine(rl, question) {
  return new Promise((resolve) => {
    rl.question(question, (answer) => resolve(answer));
  });
}

async function promptLine(rl, question) {
  const answer = await askLine(rl, question);
  if (isUserCancel(answer)) exitSkipped(rl);
  return answer.trim();
}

async function runCustomFlow(rl, rule, scan, topDomains) {
  const targetAns = await promptLine(rl, formatTargetFolderQuestion(topDomains, scan));

  let target = targetAns;
  const pick = parseInt(targetAns, 10);
  if (!Number.isNaN(pick) && pick >= 1 && pick <= topDomains.length) {
    target = atPathForDomain(topDomains[pick - 1].name, scan);
  } else if (target && !target.startsWith('@')) {
    target = `@${target}`;
  }

  const focusRaw = await promptLine(rl, formatFocusQuestion(rule));
  const focus = resolveFocusAnswer(rule, focusRaw);

  const prompt = assembleCustomPrompt(rule, target, focus);
  process.stdout.write(`\n${prompt}\n\n`);
  if (copyToClipboard(prompt)) {
    process.stdout.write('✓ Copied custom prompt to clipboard.\n');
  } else {
    process.stdout.write('(clipboard copy failed — install pbcopy/xclip/clip)\n');
  }
}

async function runInteractivePick(rl, suggestions, customIndex, rule, scan, topDomains) {
  const answer = await promptLine(
    rl,
    `Pick [${formatPickRange(customIndex)}] or Enter to skip: `
  );

  const idx = parseInt(answer, 10);
  if (idx >= 1 && idx <= suggestions.length) {
    const chosen = suggestions[idx - 1].prompt;
    if (copyToClipboard(chosen)) {
      process.stdout.write(`✓ Copied option [${idx}] to clipboard.\n`);
    }
    rl.close();
    return;
  }

  if (idx === customIndex) {
    await runCustomFlow(rl, rule, scan, topDomains);
    rl.close();
    return;
  }

  rl.close();
}

function runLinter(prompt, options = {}) {
  const cwd = options.cwd || process.cwd();
  const scan = scanWorkspace(cwd);
  const { config, totalFiles, totalTokens } = scan;
  const atFiles = extractAtFiles(prompt);
  const rule = matchRule(prompt, config.coachingRules);

  const lines = [];
  lines.push('');
  lines.push('━'.repeat(60));
  lines.push('  scopelint · 0-token pre-flight');
  lines.push('━'.repeat(60));
  lines.push('');
  lines.push(`Full-repo blast radius: ${formatNumber(totalFiles)} files / ~${formatNumber(totalTokens)} tokens`);
  if (totalFiles > (config.maxFilesWarning || 12)) {
    lines.push(`  ⚠ Above file warning threshold (${config.maxFilesWarning})`);
  }
  if (totalTokens > (config.maxTokensWarning || 25000)) {
    lines.push(`  ⚠ Above token warning threshold (~${formatNumber(config.maxTokensWarning)})`);
  }
  lines.push('');

  if (atFiles.length) {
    lines.push(`Explicit @ scopes in prompt: ${atFiles.map((f) => '@' + f).join(', ')}`);
    lines.push('');
  }

  if (rule) {
    lines.push(`Matched intent: ${rule.label || rule.intent}`);
    lines.push('');
  }

  const maxFiles = config.maxFilesWarning || 12;
  const maxTokens = config.maxTokensWarning || 25000;
  const belowThresholds = totalFiles <= maxFiles && totalTokens <= maxTokens;
  const rankedAll = rankDomains(scan);
  const subfolderDomains = countScannableSubfolderDomains(scan);

  if (belowThresholds && subfolderDomains === 0) {
    lines.push('Already well-scoped — safe to run as-is');
    lines.push('');
    process.stdout.write(lines.join('\n'));
    return;
  }

  const suggestions = buildSuggestions(scan, rule, totalTokens);
  const topDomains = rankDomainsForSuggestions(scan).slice(0, 3);
  const customIndex = suggestions.length > 0 ? suggestions.length + 1 : 1;

  if (suggestions.length) {
    lines.push('Narrowed prompts (pick one or build custom):');
    suggestions.forEach((s, i) => {
      lines.push('');
      lines.push(`  [${i + 1}] ${s.prompt}`);
      lines.push(
        `      ${formatNumber(s.fileCount)} files · ~${formatNumber(s.tokens)} tokens · ~${s.savingsPct}% savings`
      );
    });
    lines.push('');
    lines.push(`  [${customIndex}] Custom — answer 2 quick questions to build your own`);
    lines.push('');
  } else {
    lines.push('No domain buckets matched files; add "domains" in .scopelint.json or scan a larger tree.');
    lines.push('');
    lines.push(`  [1] Custom — answer 2 quick questions to build your own`);
    lines.push('');
  }

  process.stdout.write(lines.join('\n'));

  const effectiveCustomIndex = suggestions.length ? customIndex : 1;
  const wantInteractive =
    options.interactive !== false && process.stdin.isTTY && rule && topDomains.length > 0;

  if (wantInteractive) {
    const rl = createInteractiveReadline();
    if (suggestions.length) {
      runInteractivePick(rl, suggestions, effectiveCustomIndex, rule, scan, topDomains).catch(() => {
        rl.close();
      });
    } else {
      promptLine(rl, 'Pick [1-1] or Enter to skip: ')
        .then((answer) => {
          if (answer === '1') return runCustomFlow(rl, rule, scan, topDomains);
        })
        .then(() => rl.close())
        .catch(() => rl.close());
    }
  }
}

module.exports = {
  runLinter,
  runCoach: runLinter,
  extractAtFiles,
  matchRule,
  copyToClipboard,
  buildSuggestions,
  assembleCustomPrompt,
  formatFocusQuestion,
  resolveFocusAnswer,
  rankDomainsForSuggestions,
  createInteractiveReadline,
  exitSkipped,
  isUserCancel,
};