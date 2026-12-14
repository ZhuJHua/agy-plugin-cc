---
description: Show the stored final output of an agy job
argument-hint: '[job-id] [--json]'
allowed-tools: Bash(node:*)
---

Present the full stored result unchanged: verdicts, findings, workspace changes, denied actions, conversation IDs and paths.

Claude Code substitutes the arguments into this file before you read it; they are not a shell variable. Pass them as one single-quoted argument in place of `<arguments>` (escape each embedded `'` as `'\''`). Never paste them inside double quotes, where backticks and `$` would run as shell code, and never use `eval`.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" result --raw-args '<arguments>'
```

Preserve actionable stderr if the invocation fails.
