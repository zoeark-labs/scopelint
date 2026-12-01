const fs = require('fs');
const path = require('path');
const os = require('os');
const { PACKAGE_ROOT } = require('./scanner');
const {
  resolveScopelintHookCommands,
  resolveScopelintHookCommand,
} = require('./init');
const { ensureInitialHistoryMarkdown } = require('./history');

function mergeCursorStyleHooks(hooksJsonPath, submitCmd, readCmd, stopCmd) {
  let hooksConfig = { version: 1, hooks: {} };
  if (fs.existsSync(hooksJsonPath)) {
    try {
      hooksConfig = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf8'));
      if (!hooksConfig.hooks) hooksConfig.hooks = {};
      hooksConfig.version = hooksConfig.version || 1;
    } catch {
      hooksConfig = { version: 1, hooks: {} };
    }
  }

  hooksConfig.hooks.beforeSubmitPrompt = hooksConfig.hooks.beforeSubmitPrompt || [];
  if (!hooksConfig.hooks.beforeSubmitPrompt.some((h) => String(h.command || h).includes('hook submit'))) {
    hooksConfig.hooks.beforeSubmitPrompt.push({ command: submitCmd });
  }

  hooksConfig.hooks.beforeReadFile = hooksConfig.hooks.beforeReadFile || [];
  if (!hooksConfig.hooks.beforeReadFile.some((h) => String(h.command || h).includes('hook read'))) {
    hooksConfig.hooks.beforeReadFile.push({ command: readCmd });
  }

  hooksConfig.hooks.stop = hooksConfig.hooks.stop || [];
  if (!hooksConfig.hooks.stop.some((h) => String(h.command || h).includes('hook stop'))) {
    hooksConfig.hooks.stop.push({ command: stopCmd });
  }

  fs.mkdirSync(path.dirname(hooksJsonPath), { recursive: true });
  fs.writeFileSync(hooksJsonPath, JSON.stringify(hooksConfig, null, 2) + '\n');
}

function installCursorStyleIntegration(cwd, projectDirName, submitCmd, readCmd, stopCmd, commandTemplate) {
  const agentDir = path.join(cwd, projectDirName);
  const hooksJsonPath = path.join(agentDir, 'hooks.json');
  mergeCursorStyleHooks(hooksJsonPath, submitCmd, readCmd, stopCmd);

  const commandsDir = path.join(agentDir, 'commands');
  fs.mkdirSync(commandsDir, { recursive: true });
  fs.copyFileSync(commandTemplate, path.join(commandsDir, 'scopelint.md'));
}

function detectGrokBuildProjectDirs() {
  const home = os.homedir();
  const dirs = [];
  if (fs.existsSync(path.join(home, '.grok-build'))) dirs.push('.grok-build');
  if (fs.existsSync(path.join(home, '.grokbuild'))) dirs.push('.grokbuild');
  return dirs;
}

function ensureGitignoreScopelint(cwd) {
  const gitignorePath = path.join(cwd, '.gitignore');
  if (!fs.existsSync(gitignorePath)) return;
  const gi = fs.readFileSync(gitignorePath, 'utf8');
  const line = '.scopelint/';
  if (gi.includes(line) || gi.includes('.scopelint\n')) return;
  fs.appendFileSync(gitignorePath, (gi.endsWith('\n') ? '' : '\n') + line + '\n');
  process.stdout.write('Added .scopelint/ to .gitignore\n');
}

function runInit(cwd = process.cwd()) {
  const templatePath = path.join(PACKAGE_ROOT, 'templates', 'default-config.json');
  const localConfig = path.join(cwd, '.scopelint.json');

  if (!fs.existsSync(localConfig)) {
    fs.copyFileSync(templatePath, localConfig);
    process.stdout.write('Created .scopelint.json\n');
  } else {
    process.stdout.write('.scopelint.json already exists — skipped\n');
  }

  const baseDir = path.join(cwd, '.scopelint');
  fs.mkdirSync(path.join(baseDir, 'sessions'), { recursive: true });
  ensureInitialHistoryMarkdown(cwd);

  ensureGitignoreScopelint(cwd);

  const { submit: submitCmd, read: readCmd, stop: stopCmd } = resolveScopelintHookCommands(cwd);
  const commandTemplate = path.join(PACKAGE_ROOT, 'templates', 'scopelint-command.md');

  installCursorStyleIntegration(cwd, '.cursor', submitCmd, readCmd, stopCmd, commandTemplate);
  process.stdout.write('Updated .cursor/hooks.json\n');
  process.stdout.write('Wrote .cursor/commands/scopelint.md\n');

  const grokDirs = detectGrokBuildProjectDirs();
  for (const dirName of grokDirs) {
    installCursorStyleIntegration(cwd, dirName, submitCmd, readCmd, stopCmd, commandTemplate);
    process.stdout.write(`Updated ${dirName}/hooks.json (Grok Build)\n`);
    process.stdout.write(`Wrote ${dirName}/commands/scopelint.md\n`);
  }

  const claudeDir = path.join(cwd, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  const settingsPath = path.join(claudeDir, 'settings.json');

  let settings = {};
  if (fs.existsSync(settingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch {
      settings = {};
    }
  }

  settings.hooks = settings.hooks || {};

  settings.hooks.UserPromptSubmit = settings.hooks.UserPromptSubmit || [];
  if (!settings.hooks.UserPromptSubmit.some((h) => String(h.command || '').includes('hook submit'))) {
    settings.hooks.UserPromptSubmit.push({ command: submitCmd });
  }

  settings.hooks.PreToolUse = settings.hooks.PreToolUse || [];
  if (
    !settings.hooks.PreToolUse.some(
      (h) => h.matcher === 'Read' && String(h.command || '').includes('hook read')
    )
  ) {
    settings.hooks.PreToolUse.push({
      matcher: 'Read',
      command: readCmd,
    });
  }

  settings.hooks.PostToolUse = settings.hooks.PostToolUse || [];
  if (
    !settings.hooks.PostToolUse.some(
      (h) => h.matcher === 'Read' && String(h.command || '').includes('hook read')
    )
  ) {
    settings.hooks.PostToolUse.push({
      matcher: 'Read',
      command: readCmd,
    });
  }

  settings.hooks.Stop = settings.hooks.Stop || [];
  if (!settings.hooks.Stop.some((h) => String(h.command || '').includes('hook stop'))) {
    settings.hooks.Stop.push({ command: stopCmd });
  }

  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  process.stdout.write('Updated .claude/settings.json\n');

  const copilotDir = path.join(cwd, '.github', 'prompts');
  fs.mkdirSync(copilotDir, { recursive: true });
  fs.copyFileSync(commandTemplate, path.join(copilotDir, 'scopelint.prompt.md'));
  process.stdout.write('Wrote .github/prompts/scopelint.prompt.md\n');

  const windsurfDir = path.join(cwd, '.windsurf', 'workflows');
  fs.mkdirSync(windsurfDir, { recursive: true });
  fs.copyFileSync(commandTemplate, path.join(windsurfDir, 'scopelint.md'));
  process.stdout.write('Wrote .windsurf/workflows/scopelint.md\n');

  const legacyCoachCmd = path.join(cwd, '.cursor', 'commands', 'coach.md');
  if (fs.existsSync(legacyCoachCmd)) {
    fs.unlinkSync(legacyCoachCmd);
    process.stdout.write('Removed legacy .cursor/commands/coach.md\n');
  }

  process.stdout.write(
    '\nDone. Reload your editor window to activate hooks, then run: npx scopelint "prompt"\n'
  );
}

module.exports = {
  runInit,
  resolveScopelintHookCommand,
  detectGrokBuildProjectDirs,
  installCursorStyleIntegration,
};