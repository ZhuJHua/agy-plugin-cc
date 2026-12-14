---
description: Check that the Antigravity CLI (agy) is installed, signed in, and which Gemini 4 models and thinking levels this account offers
argument-hint: '[--json]'
allowed-tools: Bash(node:*)
---

Run:

Claude Code substitutes the arguments into this file before you read it; they are not a shell variable. Pass them as one single-quoted argument in place of `<arguments>` (escape each embedded `'` as `'\''`). Never paste them inside double quotes, where backticks and `$` would run as shell code, and never use `eval`.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" setup --raw-args '<arguments>'
```

Present the output to the user unchanged.

- If agy is not installed, point to https://antigravity.google. Do not try to install it yourself.
- If agy is installed but not signed in, tell the user to run `!agy` once (interactive Google sign-in), then rerun `/agy:setup`. Never handle their credentials.
- Keep the policy line: the plugin only runs the unmodified `agy -p`, as the Antigravity terms permit.
