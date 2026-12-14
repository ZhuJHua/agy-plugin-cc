---
name: agy-cli-runtime
description: Invoke the agy companion task interface from a direct handoff or the agy-rescue forwarding agent.
user-invocable: false
---

# agy task runtime

Use the loaded absolute script path:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" task ...
```

Claude substitutes this path when it loads plugin Markdown. It is not a shell environment variable; do not scan caches or pick another installation.

## Arguments

- For a slash-command argument string use `task --raw-args '<arguments>'`, quoted as one literal single-quoted value (escape `'` as `'\''`). Only the leading flags are decoded; the request text stays byte-for-byte.
- For structured callers pass controls as argv, then `--`, then the literal request, or use `--prompt-file <path>` for long text. Never `eval`.
- Pass task text verbatim. For a resumed conversation send only the new instruction and changed constraints.
- Leave `--model` and `--effort` unset unless selected. Aliases `carbon` and `neon` (also `hydrogen`) resolve to `gemini-4-<family>-<effort>` (defaults: Neon and Hydrogen `high`, Carbon `medium`). Carbon offers `low`–`high` only; the runtime validates against `agy models` and lists the levels on offer.
- Permission tiers, chosen per invocation and never escalated after a failure:
  - default **read-only**: default agy mode via `--settings` (`agentMode: ""`); writes, commands, URL execution, downloads and MCP tools denied.
  - `--write`: `--mode accept-edits`; workspace edits allowed, commands and MCP tools denied, nothing committed. Use for authorized implementation.
  - `--auto`: `--mode auto --sandbox`; edits plus commands in agy's terminal sandbox. Only when explicitly selected.
  - `--full-access`: `--dangerously-skip-permissions`. Only when explicitly selected for this invocation.
  The user's own deny rules from `~/.gemini/antigravity-cli/settings.json` are merged into every tier.
- `--resume` continues the latest agy conversation in this workspace; `--thread <conversation-id>` a specific one; `--fresh` starts new. A conversation still in use by a running job is refused. Only one tier flag per call.
- Prompts over 96 KB keep their instructions inline and move the request or diff to a private file in the job directory; agy gets a read grant for that file only.
- Bash tool `timeout`: `600000`. The observer waits 9 minutes by default (`--timeout-ms`). `--job-timeout` sets agy's own `--print-timeout` (tasks default `30m`, reviews `20m`). Exit 124 means still running.

## Return

Invoke `task` once per handoff and return stdout verbatim, including job and conversation IDs, workspace changes, denied actions, errors and recovery commands. A launch receipt or lost observer is not completion; the main session uses `/agy:await <job-id>`.
