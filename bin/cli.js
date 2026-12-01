#!/usr/bin/env node

const { runLinter, exitSkipped } = require('../src/linter');
const { runInit } = require('../src/installer');
const { runRecorder, runReport } = require('../src/recorder');
const { runHistory } = require('../src/history');
const { version } = require('../package.json');

const HELP = `
scopelint v${version} – 0-token pre-flight scoping & Flight Recorder

Commands:
  scopelint "<prompt>"
      Pre-flight blast-radius check and narrowed @path prompt suggestions
      (0 LLM tokens; clipboard picks are not logged to history).
      Example: scopelint "audit auth sessions"

  scopelint init
      Create .scopelint.json, add .scopelint/ to .gitignore, wire hooks for
      Grok Build (Cursor) and Claude Code (submit / read / stop).

  scopelint history [query | #]
      List, search, or open a submitted prompt from hook history
      (.scopelint/history.md). Examples:
        scopelint history
        scopelint history rbac
        scopelint history 1

  scopelint report
      Print last agent session file reads and token estimates
      (.scopelint/last-run.md).

Hook commands (installed by init; stdin JSON):
  scopelint hook submit | read | stop

Config merge: ./.scopelint.json → ~/.scopelint.json → package defaults
Retention: history.maxEntries (100), report.maxSessions (30), report.maxFiles (50)
`.trim();

function main() {
  const argv = process.argv.slice(2);

  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    process.exit(0);
  }

  if (argv[0] === 'init') {
    runInit();
    process.exit(0);
  }

  if (argv[0] === 'report') {
    runReport(process.cwd());
    return;
  }

  if (argv[0] === 'history') {
    runHistory(argv.slice(1), process.cwd());
    return;
  }

  if (argv[0] === 'hook') {
    const mode = argv[1];
    if (mode === 'read' || mode === 'stop' || mode === 'submit') {
      runRecorder(mode, process.cwd());
      return;
    }
    process.stderr.write(
      'Unknown hook mode. Use: scopelint hook submit | hook read | hook stop\n'
    );
    process.exit(1);
  }

  const prompt = argv.join(' ').trim();
  if (!prompt) {
    console.log(HELP);
    process.exit(1);
  }

  if (process.stdin.isTTY) {
    process.on('SIGINT', () => exitSkipped());
  }

  runLinter(prompt);
}

main();