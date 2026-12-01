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

After `scopelint init`, hooked agents (Grok Build / Cursor, Claude Code) **automatically record submitted prompts** to `.scopelint/history.jsonl`. Pre-flight clipboard picks are **not** logged—only prompts actually sent to the agent.

```bash
npx scopelint report    # last file-read Flight Recorder summary
npx scopelint history   # search submitted prompts & responses
```

See the scopelint README for `.scopelint.json` configuration.