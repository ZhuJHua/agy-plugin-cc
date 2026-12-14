---
description: Cancel an active agy job while keeping its history
argument-hint: '[job-id] [--json]'
allowed-tools: Bash(node:*)
---

Only run this when the user explicitly asked to cancel or stop the job. A wait timeout or a slow job is not permission to cancel. Cancellation keeps the record, partial output and log; it does not revert edits.

Claude Code substitutes the arguments into this file before you read it; they are not a shell variable. Pass them as one single-quoted argument in place of `<arguments>` (escape each embedded `'` as `'\''`). Never paste them inside double quotes, where backticks and `$` would run as shell code, and never use `eval`.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" cancel --raw-args '<arguments>'
```

Preserve actionable stderr if the invocation fails.
