const fs = require('fs');
const path = require('path');
const os = require('os');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const DEFAULT_CONFIG_PATH = path.join(PACKAGE_ROOT, 'templates', 'default-config.json');
const MAX_SCAN_FILE_BYTES = 500 * 1024;
const MIN_DOMAIN_FILES = 1;

const UNIVERSAL_VENDOR_IGNORE = [
  'node_modules/**',
  'vendor/**',
  'venv/**',
  'target/**',
  'dist/**',
  'build/**',
  '__pycache__/**',
  'Pods/**',
  'coverage/**',
  'ios/**',
  'android/**',
  'tmp/**',
  'temp/**',
];

const BINARY_MEDIA_IGNORE = [
  '*.lock',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  '*.png',
  '*.jpg',
  '*.jpeg',
  '*.gif',
  '*.webp',
  '*.ico',
  '*.svg',
  '*.mp4',
  '*.mov',
  '*.mp3',
  '*.wav',
  '*.pdf',
  '*.zip',
  '*.tar',
  '*.gz',
  '*.woff',
  '*.woff2',
  '*.ttf',
  '*.eot',
  '*.db',
  '*.sqlite',
  '*.bin',
];

const CONTAINER_DIRS = new Set(['src', 'apps', 'packages', 'services', 'crates', 'cmd', 'internal', 'app']);

const SKIP_TOP_DOMAIN_DIRS = new Set([
  'node_modules',
  'vendor',
  'dist',
  'build',
  'target',
  'coverage',
  'tmp',
  'temp',
  'venv',
  '__pycache__',
  'Pods',
  'ios',
  'android',
]);

function deepMerge(target, source) {
  const out = { ...target };
  for (const key of Object.keys(source || {})) {
    if (
      source[key] &&
      typeof source[key] === 'object' &&
      !Array.isArray(source[key]) &&
      target[key] &&
      typeof target[key] === 'object' &&
      !Array.isArray(target[key])
    ) {
      out[key] = deepMerge(target[key], source[key]);
    } else {
      out[key] = source[key];
    }
  }
  return out;
}

function loadConfig(cwd = process.cwd()) {
  let config = JSON.parse(fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8'));
  const globalPath = path.join(os.homedir(), '.scopelint.json');
  if (fs.existsSync(globalPath)) {
    config = deepMerge(config, JSON.parse(fs.readFileSync(globalPath, 'utf8')));
  }
  const localPath = path.join(cwd, '.scopelint.json');
  if (fs.existsSync(localPath)) {
    config = deepMerge(config, JSON.parse(fs.readFileSync(localPath, 'utf8')));
  }
  return config;
}

function parseGitignorePatterns(cwd) {
  const giPath = path.join(cwd, '.gitignore');
  if (!fs.existsSync(giPath)) return [];
  let raw;
  try {
    raw = fs.readFileSync(giPath, 'utf8');
  } catch {
    return [];
  }
  const patterns = [];
  for (const line of raw.split('\n')) {
    let p = line.trim();
    if (!p || p.startsWith('#')) continue;
    if (p.startsWith('!')) continue;
    p = p.replace(/^\//, '');
    if (p.endsWith('/')) {
      patterns.push(`${p}**`);
    } else if (!p.includes('*') && !p.includes('/')) {
      patterns.push(`${p}/**`);
      patterns.push(p);
    } else {
      patterns.push(p);
    }
  }
  return patterns;
}

function buildIgnorePatterns(cwd, config) {
  const custom = config.ignore || [];
  const gitignore = parseGitignorePatterns(cwd);
  const merged = [
    ...UNIVERSAL_VENDOR_IGNORE,
    ...BINARY_MEDIA_IGNORE,
    ...gitignore,
    ...custom,
  ];
  return [...new Set(merged)];
}

function globToRegex(pattern) {
  const normalized = pattern.replace(/\\/g, '/');
  let re = '^';
  let i = 0;
  while (i < normalized.length) {
    if (normalized[i] === '*' && normalized[i + 1] === '*') {
      re += '.*';
      i += 2;
      if (normalized[i] === '/') i++;
      continue;
    }
    if (normalized[i] === '*') {
      re += '[^/]*';
      i++;
      continue;
    }
    if (normalized[i] === '?') {
      re += '[^/]';
      i++;
      continue;
    }
    const ch = normalized[i];
    if ('.+^${}()|[]\\'.includes(ch)) re += '\\' + ch;
    else re += ch;
    i++;
  }
  re += '$';
  return new RegExp(re);
}

function compileIgnorePatterns(ignore) {
  return (ignore || []).map((p) => globToRegex(p.replace(/^\*\*\//, '**/').replace(/^\//, '')));
}

function shouldIgnore(relativePath, patterns, regexes) {
  const norm = relativePath.replace(/\\/g, '/');
  const parts = norm.split('/');
  for (const pattern of patterns) {
    const pat = pattern.replace(/\\/g, '/');
    if (pat.includes('**')) {
      const suffix = pat.replace(/^\*\*\//, '');
      if (suffix === '**') return true;
      if (norm.includes(suffix.replace(/\*/g, '')) && pat.match(/\*\*/)) {
        const re = globToRegex(pat);
        if (re.test(norm) || parts.some((_, idx) => re.test(parts.slice(idx).join('/')))) {
          return true;
        }
      }
    }
    const base = path.basename(norm);
    if (pat === base || globToRegex(pat).test(norm) || globToRegex(pat).test(base)) {
      return true;
    }
  }
  for (const re of regexes) {
    if (re.test(norm) || re.test(baseName(norm))) return true;
    for (let i = 0; i < parts.length; i++) {
      const sub = parts.slice(i).join('/');
      if (re.test(sub)) return true;
    }
  }
  return false;
}

function baseName(p) {
  return p.replace(/\\/g, '/').split('/').pop();
}

function walkDir(root, dir, ignorePatterns, ignoreRegexes, files) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (ent.isDirectory() && ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    const rel = path.relative(root, full).replace(/\\/g, '/');
    if (shouldIgnore(rel, ignorePatterns, ignoreRegexes)) continue;
    if (ent.isDirectory()) {
      walkDir(root, full, ignorePatterns, ignoreRegexes, files);
    } else if (ent.isFile()) {
      if (ent.name.startsWith('.')) continue;
      let size = 0;
      try {
        size = fs.statSync(full).size;
      } catch {
        continue;
      }
      if (size > MAX_SCAN_FILE_BYTES) continue;
      files.push({ path: rel, fullPath: full, bytes: size, tokens: Math.ceil(size / 4) });
    }
  }
}

function listTopLevelDirs(root) {
  const names = [];
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (ent.isDirectory() && !ent.name.startsWith('.')) names.push(ent.name);
    }
  } catch {
    /* empty */
  }
  return names;
}

function listCodeSubdirs(root, parent) {
  const full = path.join(root, parent);
  if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) return [];
  try {
    return fs
      .readdirSync(full, { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && !ent.name.startsWith('.'))
      .map((ent) => `${parent}/${ent.name}`);
  } catch {
    return [];
  }
}

function domainHasMinFiles(files, globPrefix) {
  const prefix = globPrefix.replace(/\/\*\*$/, '/');
  let count = 0;
  for (const f of files) {
    if (f.path === prefix.replace(/\/$/, '') || f.path.startsWith(prefix)) {
      count++;
      if (count >= MIN_DOMAIN_FILES) return true;
    }
  }
  return count >= MIN_DOMAIN_FILES;
}

function inferDomainsFromFilesystem(root, files) {
  const domains = {};
  const topDirs = listTopLevelDirs(root);

  for (const parent of CONTAINER_DIRS) {
    const parentPath = path.join(root, parent);
    if (!fs.existsSync(parentPath)) continue;

    const subs = listCodeSubdirs(root, parent);
    if (subs.length > 0) {
      for (const sub of subs) {
        const glob = `${sub}/**`;
        if (domainHasMinFiles(files, glob)) {
          domains[sub.replace(/\//g, '_')] = [glob];
        }
      }
      continue;
    }

    const containerGlob = `${parent}/**`;
    if (domainHasMinFiles(files, containerGlob)) {
      domains[parent] = [containerGlob];
    }
  }

  for (const d of topDirs) {
    if (SKIP_TOP_DOMAIN_DIRS.has(d) || CONTAINER_DIRS.has(d)) continue;
    const glob = `${d}/**`;
    if (domainHasMinFiles(files, glob)) {
      domains[d] = [glob];
    }
  }

  if (Object.keys(domains).length === 0) {
    for (const d of topDirs) {
      if (SKIP_TOP_DOMAIN_DIRS.has(d)) continue;
      const glob = `${d}/**`;
      if (domainHasMinFiles(files, glob)) domains[d] = [glob];
    }
  }

  return domains;
}

function fileMatchesDomain(filePath, globs) {
  const norm = filePath.replace(/\\/g, '/');
  return globs.some((g) => {
    const pattern = g.replace(/\\/g, '/');
    const re = globToRegex(pattern);
    if (re.test(norm)) return true;
    const prefix = pattern.replace(/\/\*\*$/, '/');
    if (prefix && norm.startsWith(prefix)) return true;
    return false;
  });
}

function sortDomainEntries(domainMap) {
  return Object.entries(domainMap).sort((a, b) => {
    const depthA = (a[1][0] || '').split('/').length;
    const depthB = (b[1][0] || '').split('/').length;
    return depthB - depthA;
  });
}

function scanWorkspace(cwd = process.cwd()) {
  const config = loadConfig(cwd);
  const ignorePatterns = buildIgnorePatterns(cwd, config);
  const ignoreRegexes = compileIgnorePatterns(ignorePatterns);
  const files = [];
  walkDir(cwd, cwd, ignorePatterns, ignoreRegexes, files);

  let domainMap =
    config.domains && Object.keys(config.domains).length > 0
      ? config.domains
      : inferDomainsFromFilesystem(cwd, files);

  const byDomain = {};
  const unassigned = [];

  for (const [name, globs] of Object.entries(domainMap)) {
    byDomain[name] = { globs, files: [], fileCount: 0, tokens: 0, bytes: 0 };
  }

  for (const f of files) {
    let matched = false;
    for (const [name, globs] of sortDomainEntries(domainMap)) {
      if (fileMatchesDomain(f.path, globs)) {
        byDomain[name].files.push(f);
        byDomain[name].fileCount++;
        byDomain[name].tokens += f.tokens;
        byDomain[name].bytes += f.bytes;
        matched = true;
        break;
      }
    }
    if (!matched) unassigned.push(f);
  }

  const totalFiles = files.length;
  const totalTokens = files.reduce((s, f) => s + f.tokens, 0);

  return {
    config,
    cwd,
    files,
    totalFiles,
    totalTokens,
    byDomain,
    unassigned,
    domainMap,
  };
}

function tokenSavingsPercent(domainTokens, totalTokens) {
  if (totalTokens <= 0) return 0;
  const raw = Math.round((1 - domainTokens / totalTokens) * 100);
  return Math.min(99, Math.max(0, raw));
}

function rankDomains(scan) {
  return Object.entries(scan.byDomain)
    .map(([name, data]) => ({ name, ...data }))
    .filter((d) => d.fileCount >= MIN_DOMAIN_FILES)
    .sort((a, b) => b.tokens - a.tokens);
}

function countScannableSubfolderDomains(scan) {
  return rankDomains(scan).filter((d) => {
    const g = (d.globs?.[0] || scan.domainMap[d.name]?.[0] || '').replace(/\/\*\*$/, '');
    return g.replace(/\\/g, '/').split('/').filter(Boolean).length >= 2;
  }).length;
}

function domainPathForPrompt(domainKey, scan) {
  const globs = scan.domainMap[domainKey];
  if (!globs || !globs[0]) return domainKey.replace(/_/g, '/');
  const g = globs[0].replace(/\\/g, '/').replace(/\/\*\*$/, '').replace(/\/\*\*\/\*\*$/, '');
  return g || domainKey.replace(/_/g, '/');
}

module.exports = {
  loadConfig,
  scanWorkspace,
  PACKAGE_ROOT,
  MAX_SCAN_FILE_BYTES,
  tokenSavingsPercent,
  rankDomains,
  domainPathForPrompt,
  buildIgnorePatterns,
  countScannableSubfolderDomains,
};