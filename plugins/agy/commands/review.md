---
description: Run a read-only Gemini code review of local git changes through the Antigravity CLI
argument-hint: '[--wait|--background] [--timeout-ms <ms>] [--base <ref>] [--scope auto|working-tree|branch] [--model carbon|neon|<slug>] [--effort <effort>] [--job-timeout <dur>] [--prompt-file <path>] [focus ...]'
allowed-tools: Bash(node:*)
---

Run only when the user requested this agy review or an accepted plan includes it. The review is read-only: do not edit files or fix findings here.

Original arguments:
$ARGUMENTS

Reviews correctness and regressions of the working tree (uncommitted and untracked changes) or of the branch against its base. Optional focus text after the flags narrows attention. Use `/agy:adversarial-review` to challenge the design itself. Forward `--model` and `--effort` chosen by the user or an accepted plan; otherwise leave them unset. The runtime embeds the diff (diffs over 400 KB are truncated; prompts over 96 KB move the diff to a file Gemini pages through), grants agy read access to the repository root only, and validates the JSON verdict. `--base` reviews committed branch work only: uncommitted edits, including everything a `--write` run produced, need `--scope working-tree`, and combining `--base` with `--scope working-tree` is rejected.

Claude Code substitutes the arguments into this file before you read it; they are not a shell variable. Pass them as one single-quoted argument in place of `<arguments>` (escape each embedded `'` as `'\''`). Never paste them inside double quotes, where backticks and `$` would run as shell code, and never use `eval`. For long request or focus text, write it to a file and pass `--prompt-file <path>` instead.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" review --raw-args '<arguments>'
```

Wait by default. Use `--background` when explicitly requested or when an accepted workflow calls for a parallel cross-review; the companion detaches its own worker.

Set the Bash tool `timeout` to `600000`. The foreground observer waits up to 9 minutes by default (`--timeout-ms` changes that). Exit 124 means the job is still running: await it again when the result is needed; never report it as failed or complete.

Return stdout unchanged. A launch receipt is not a review. Only a completed `approve` clears the reviewed scope. Relay `needs-attention` findings and `inconclusive` evidence gaps separately. Failed or invalid output leaves the review incomplete; never fabricate findings.
