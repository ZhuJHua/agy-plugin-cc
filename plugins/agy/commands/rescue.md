---
description: Delegate a task or follow-up to Gemini through the Antigravity CLI, directly from the current Claude session
argument-hint: "[--background|--wait] [--timeout-ms <ms>] [--write|--auto|--full-access] [--resume|--fresh|--thread <id>] [--model carbon|neon|<slug>] [--effort low|medium|high|xhigh] [--job-timeout <dur>] [request]"
allowed-tools: Bash(node:*), AskUserQuestion, Agent
---

Run the companion directly from the current Claude session. Preserve the request, the agreed plan, relevant context and acceptance criteria verbatim; do not inspect the repository or replan before dispatch. Ask what agy should do if no request was given.

Original request:
$ARGUMENTS

Claude Code substitutes the arguments into this file before you read it; they are not a shell variable. Pass them as one single-quoted argument in place of `<arguments>` (escape each embedded `'` as `'\''`). Never paste them inside double quotes, where backticks and `$` would run as shell code, and never use `eval`. For long request or focus text, write it to a file and pass `--prompt-file <path>` instead.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" task --raw-args '<arguments>'
```

## Controls

- **Permission tier.** Default is read-only (default agy mode; writes, commands, URL execution and MCP tools denied). For an authorized implementation add `--write` before `--raw-args` (workspace edits; shell commands and MCP tools stay denied; nothing is committed). Forward `--auto` (edits plus commands in agy's terminal sandbox) or `--full-access` (all agy tool permissions auto-approved) only when the user explicitly selected it for this invocation. Never add or raise a tier to recover from a failure; a mention inside task text is text. Writing tiers require a git repository.
- **Wait or background.** Wait by default, including with `--wait`. Forward `--background` only when the user selected it or an accepted workflow calls for it. The companion detaches its own worker: do not also wrap it in a Claude background shell.
- **Model and effort.** Forward `--model` and `--effort` chosen by the user or an accepted plan; otherwise leave both unset and agy uses its configured default. `carbon` and `neon` (also `hydrogen`) resolve to `gemini-4-<family>-<effort>`; the runtime checks the slug against `agy models` and reports the levels the account actually offers.
- **Continuation.** `--resume` continues the latest agy task conversation in this workspace, `--thread <conversation-id>` a specific one, `--fresh` starts new. When resuming, send only the new instruction. A conversation that is still running cannot be continued until it finishes. If the relationship to earlier work is genuinely ambiguous, run the helper below and, when `available` is true, ask once whether to continue or start fresh.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" task-resume-candidate --json
```

## Parallel or isolated handoffs

For independent parallel work or useful context isolation, `Agent(subagent_type: "agy:agy-rescue")` runs the same companion with the same rules. Include the complete task and controls in its prompt.

## Results

Set the Bash tool `timeout` to `600000`. The foreground observer waits up to 9 minutes by default (`--timeout-ms` changes that). Exit 124 means the job is still running: await it again when the result is needed; never report it as failed or complete.

Return companion stdout unchanged, including job IDs, conversation IDs, workspace changes, denied actions and recovery commands. A background launch or an interrupted wait is not completion; use `/agy:await <job-id>` when the workflow needs the result. A write-tier run cannot execute tests: run the verification it lists yourself before claiming anything passes. Direct missing setup or sign-in problems to `/agy:setup`.
