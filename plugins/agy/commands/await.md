---
description: Wait for an agy job and return its stored result
argument-hint: '<job-id> [--timeout-ms <ms>] [--json]'
allowed-tools: Bash(node:*)
---

Wait for the identified job when the current workflow needs its result. Set the Bash tool `timeout` to `600000`. The foreground observer waits up to 9 minutes by default (`--timeout-ms` changes that). Exit 124 means the job is still running: await it again when the result is needed; never report it as failed or complete. Return the terminal result unchanged. On exit 124 report the job ID and the await, status and result commands; never cancel because a wait ended.

Claude Code substitutes the arguments into this file before you read it; they are not a shell variable. Pass them as one single-quoted argument in place of `<arguments>` (escape each embedded `'` as `'\''`). Never paste them inside double quotes, where backticks and `$` would run as shell code, and never use `eval`.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" await --raw-args '<arguments>'
```

Preserve actionable stderr if the invocation fails.
