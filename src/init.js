const fs = require('fs');
const path = require('path');
const { PACKAGE_ROOT } = require('./scanner');

const NPX_HOOK_PREFIX = 'npx --yes scopelint';

function isNpxCachePath(filePath) {
  if (!filePath) return false;
  const norm = path.normalize(filePath).replace(/\\/g, '/');
  return norm.includes('/_npx/');
}

function resolveCliPath(cwd = process.cwd()) {
  const projectCli = path.join(cwd, 'node_modules', 'scopelint', 'bin', 'cli.js');
  if (fs.existsSync(projectCli) && !isNpxCachePath(projectCli)) {
    return projectCli;
  }
  const packageCli = path.join(PACKAGE_ROOT, 'bin', 'cli.js');
  if (fs.existsSync(packageCli) && !isNpxCachePath(packageCli)) {
    return packageCli;
  }
  return null;
}

function resolveHookCommandPrefix(cwd = process.cwd()) {
  const entryScript = process.argv[1] || '';

  if (isNpxCachePath(entryScript)) {
    return NPX_HOOK_PREFIX;
  }

  const cliPath = resolveCliPath(cwd);
  if (cliPath) {
    return `${JSON.stringify(process.execPath)} ${JSON.stringify(cliPath)}`;
  }

  return NPX_HOOK_PREFIX;
}

function resolveScopelintHookCommands(cwd = process.cwd()) {
  const base = resolveHookCommandPrefix(cwd);
  return {
    submit: `${base} hook submit`,
    read: `${base} hook read`,
    stop: `${base} hook stop`,
  };
}

/** @deprecated Use resolveHookCommandPrefix — kept for importers */
function resolveScopelintHookCommand(cwd = process.cwd()) {
  return resolveHookCommandPrefix(cwd);
}

module.exports = {
  resolveHookCommandPrefix,
  resolveScopelintHookCommands,
  resolveScopelintHookCommand,
  resolveCliPath,
  isNpxCachePath,
  NPX_HOOK_PREFIX,
};