---
description: Zero-token pre-flight prompt scope check before starting an agent task
---

# scopelint

Before the agent edits or reads the repo, run scopelint on your intent to estimate blast radius and get narrowed `@path` prompts (no LLM tokens).

## Steps

1. Take the user's task (or your draft prompt) as plain text.
2. In the project root, run:

```bash
npx scopelint "PASTE THE TASK HERE"
```

1. Share the scopelint output: blast radius, the three scoping questions, and the top narrowed prompts.
2. Prefer a narrowed `@domain` prompt over an unscoped full-repo request when it fits the task.

For hook-based agents (Cursor, Claude Code), Flight Recorder logs file reads automatically after `scopelint init`. On other agents, run `scopelint report` after a session for a filesystem-based summary.

See the scopelint README for `.scopelint.json` configuration.