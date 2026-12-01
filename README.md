# scopelint

**scopelint** is a zero-dependency Node.js CLI that helps you scope AI coding agent work **before** it burns context. It also records what actually happened **after**.


| Phase                                   | What you get                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Pre-flight** (`scopelint "<prompt>"`) | Repo blast radius (files / ~tokens), three narrowed prompt picks, or a custom builder—**no LLM calls** |
| **Flight Recorder** (hooks)             | Per-session file reads → `.scopelint/last-run.md`                                                      |
| **Prompt history** (hooks)              | Submitted prompts only → `.scopelint/history.jsonl` + table at `.scopelint/history.md`                 |


Works with **Grok Build (Cursor)**, **Claude Code**, and other agents (pre-flight everywhere; hooks + history on supported editors).

## Quick start

Initialize scopelint

```bash
npx scopelint init
```

Before you prompt an agent, run `scopelint “<prompt>”`

```bash
npx scopelint "<prompt>"

# Examples:
scopelint "do a security audit"
scopelint "fix the login bug"
scopelint "refactor the checkout flow"
scopelint "explain how billing works"
```

In a TTY, pick `1`–`3` (or `4` Custom) to copy a scoped prompt. 

### Inspecting Sessions & Prompt History

Once `scopelint init` is set up, your editor records file reads and submitted prompts automatically in the background. Run these anytime:

```bash
npx scopelint report          # view files read & token estimate from the last session
npx scopelint history         # list recent submitted prompts
npx scopelint history api     # search past prompts by keyword
npx scopelint history 1       # view full prompt #1 and optionally copy to clipboard
```



## Command reference


| Command                         | Purpose                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------- |
| `scopelint "<prompt>"`          | Scan workspace, match intent, suggest narrowed `@domain` prompts              |
| `scopelint init`                | `.scopelint.json`, `.gitignore`, Cursor / Claude hooks & slash templates      |
| `scopelint history [query \| #]` | List, search by keyword, or inspect a past prompt (see .scopelint/history.md) |
| `scopelint report`              | Last session reads & tokens (see `.scopelint/last-run.md`)                    |


After `init`, hooked agents run `scopelint hook submit | read | stop` automatically (stdin JSON, fail-open).

## Tool compatibility

`npx scopelint "<prompt>"` works with any AI coding assistant. `scopelint init` also configures automatic background recording and slash workflows where supported:


| Tool                                             | Automatic Background Recording (`history` & `report`) | Slash / Prompt Workflow | How It Integrates                                                  |
| ------------------------------------------------ | ----------------------------------------------------- | ----------------------- | ------------------------------------------------------------------ |
| **Cursor**                                       | **Yes**                                               | Yes                     | `.cursor/hooks.json` & `.cursor/commands/scopelint.md`             |
| **Claude Code**                                  | **Yes**                                               | Yes                     | `.claude/settings.json` (`UserPromptSubmit`, `PreToolUse`, `Stop`) |
| **Windsurf**                                     | **No** (CLI only)                                     | Yes                     | `.windsurf/workflows/scopelint.md` (`/scopelint`)                  |
| **GitHub Copilot**                               | **No** (CLI only)                                     | Yes                     | `.github/prompts/scopelint.prompt.md` (`/scopelint`)               |
| **Other Agents** (Cline, Aider, Codex CLI, etc.) | **No** (CLI only)                                     | Manual CLI              | Run `npx scopelint "<prompt>"` in your terminal before prompting   |




## Language-agnostic workspace scanning

The scanner is built for real repos, not toy trees:

- **Live** `.gitignore` merged with universal vendor/build ignores (`node_modules`, `venv`, `target`, `dist`, `Pods`, …) and your `.scopelint.json` `ignore` list
- Skips **hidden directories** (`.git`, `.cursor`, `.cache`, …), **binary/media** extensions, and files **> 500 KB**
- **Monorepo drill-down**: containers `src`, `apps`, `packages`, `services`, `crates`, `cmd`, `internal`, `app` expose immediate children as domains (e.g. `@packages/auth`)
- **Code-first ranking**: docs/static folders (`docs`, `public`, `assets`, …) are deprioritized so `lib`, `api`, `hooks` surface first
- Domains need only **1 file** to count; pre-flight always offers **3** narrowed suggestions when any code domain exists



## Agent compatibility


| Agents                             | Pre-flight                           | Recorder & history                                                |
| ---------------------------------- | ------------------------------------ | ----------------------------------------------------------------- |
| Grok Build (Cursor), Claude Code   | CLI + slash command                  | Hooks: submit on prompt, read on file access, stop on session end |
| Windsurf, Copilot, Cline, Aider, … | CLI + workflow templates from `init` | `scopelint report` filesystem fallback (last 10 min activity)     |


`scopelint init` writes `.cursor/`, `.claude/`, `.github/prompts/`, `.windsurf/workflows/`, and mirrors `.grok-build/` or `.grokbuild/` **only if** that folder exists in your home directory.

## Configuration

`scopelint init` copies defaults to `.scopelint.json`. Merge order: package template → `~/.scopelint.json` → `./.scopelint.json`.


| Key                                    | Default      | Meaning                                           |
| -------------------------------------- | ------------ | ------------------------------------------------- |
| `maxFilesWarning` / `maxTokensWarning` | 12 / 25000   | Pre-flight warning thresholds                     |
| `ignore`                               | see template | Extra globs for the scanner                       |
| `domains`                              | `{}`         | Manual domain → glob map (auto-inferred if empty) |
| `coachingRules`                        | built-in     | Intent regexes & prompt templates                 |
| `history.maxEntries`                   | 100          | Cap `.scopelint/history.jsonl`                    |
| `report.maxSessions`                   | 30           | Cap `.scopelint/sessions/*.jsonl`                 |
| `report.maxFiles`                      | 50           | Max file rows in `.scopelint/last-run.md`         |




## Install

```bash
npm install -g scopelint
# or
npx scopelint --help
```

