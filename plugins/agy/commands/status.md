---
description: Show agy jobs and their progress in this repository
argument-hint: '[job-id] [--all] [--json]'
allowed-tools: Bash(node:*)
---

Query progress for a job in the current workflow or one the user asked about. Present the output unchanged; do not infer completion from elapsed time.

Claude Code substitutes the arguments into this file before you read it; they are not a shell variable. Pass them as one single-quoted argument in place of `<arguments>` (escape each embedded `'` as `'\''`). Never paste them inside double quotes, where backticks and `$` would run as shell code, and never use `eval`.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" status --raw-args '<arguments>'
```

Preserve actionable stderr if the invocation fails.
