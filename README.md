# agy plugin for Claude Code

Use Gemini from inside Claude Code through the [Antigravity CLI](https://antigravity.google) (`agy`): run read-only code reviews, or hand tasks to Gemini and collect the results.

It follows the command shape of [codex-plugin-cc](https://github.com/ZhuJHua/codex-plugin-cc), so `/agy:*` works like `/codex:*`.

## What you get

- `/agy:review`: read-only Gemini review of the working tree or branch, with a validated JSON verdict
- `/agy:adversarial-review`: a review that challenges the design, and accepts focus text
- `/agy:rescue`: hand a task or follow-up to Gemini, read-only by default or with `--write`
- `/agy:status`, `/agy:await`, `/agy:result`, `/agy:cancel`: manage background jobs
- `/agy:setup`: check the install and sign-in, and list the Gemini 4 models and levels your account offers
- The `agy:agy-rescue` subagent, for parallel or isolated handoffs

## Antigravity policy: what this plugin does and does not do

Paragraph 6 of the [Antigravity Additional Terms](https://antigravity.google/terms) and the [FAQ](https://antigravity.google/docs/faq/) permit running the **unmodified** Antigravity harness through its supported interfaces. Among their examples are headless CLI use (`agy -p`) and calling it as a tool or subagent from another harness. The FAQ answers this for Claude Code by name. Paragraph 6 prohibits three things, and here is how the plugin stays clear of each:

| Prohibited by ¶6 | What this plugin does |
| --- | --- |
| (a) Using Antigravity entitlements or credentials (such as OAuth tokens) directly in third-party software | Never reads, copies or forwards credentials. The only agy file it reads is the `permissions` block of `~/.gemini/antigravity-cli/settings.json`. Sign-in happens in `agy` itself. |
| (b) Modifying or bypassing the runtime, or repurposing the harness as a raw model proxy for an external agent loop or inference backend | Spawns your installed `agy` binary with documented flags only (`-p`, `--output-format`, `--model`, `--effort`, `--mode`, `--settings`, `--add-dir`, `--conversation`, `--json-schema`, `--print-timeout`, `--sandbox`, `--dangerously-skip-permissions`). Each run is a whole delegated task or review that agy carries out with its own tools. Claude never uses it to produce its own next step. No MCP server, API or automatic retry loop is exposed. |
| (c) Sharing, pooling or reselling individual entitlements across multiple users | Uses only the signed-in account of the person running Claude Code. Do not install it on a shared machine or CI runner where one Antigravity account serves several people. |

Also relevant from the same terms:

- **Your code goes to Google.** The service records interactions while it runs (¶3). On consumer plans, Google may use interactions to improve its products (¶5); business Team plans are excluded by default. Reviews send the diff, and tasks send your request. Gemini can also open files under the repository. Do not point it at code you may not share.
- **You are responsible for what the agent does** (¶4). The headless docs advise preferring scoped `permissions.allow` rules over `--dangerously-skip-permissions`. That is why `--full-access` exists only as an explicit per-run choice.
- **Business accounts** follow the terms their administrator accepted, and AI developer tools may be turned off in Gemini Enterprise. Check with your administrator before you rely on this plugin there.
- **Quota.** Each run counts against your plan's limits; see the [Plans page](https://antigravity.google/docs/plans) and `agy usage`. The plugin never retries on its own. Keep background and parallel jobs proportionate.

The terms and FAQ show no date and have changed before. Google decides individual cases, and violations can suspend Antigravity access, with an appeal path. Re-read both pages when they change.

## Requirements

- Antigravity CLI. Install it from [antigravity.google](https://antigravity.google), then sign in once interactively by running `agy`. Headless runs reuse the cached credentials.
- Node.js 18.18 or later
- git, for reviews and for every writing tier

## Install

```bash
/plugin marketplace add ZhuJHua/agy-plugin-cc
/plugin install agy@zhujhua-agy
/reload-plugins
/agy:setup
```

For local development: `claude --plugin-dir ./plugins/agy`.

## Models and thinking levels

agy exposes each Gemini 4 model as a slug that includes its thinking level, for example `gemini-4-neon-high`. You can pass `--model carbon|neon` (Hydrogen is also accepted) with `--effort low|medium|high|xhigh`, or a full slug. Before launching, the runtime checks the slug against `agy models` and lists the levels your account offers.

| Family | Levels in agy | Alias default | Google's positioning |
| --- | --- | --- | --- |
| Hydrogen | low, medium, high, xhigh | high | Fast daily driver for agentic coding, scaffolding, tests, docs, scripts |
| Neon | low, medium, high, xhigh | high | Balances depth and efficiency; complex multi-file debugging and refactors; long-running agent work |
| Carbon | low, medium, high | medium | Deepest reasoning; architecture, security-sensitive and long-horizon work; slowest and most tokens |

If you leave out both `--model` and `--effort`, agy uses its own configured default. The [collaboration skill](https://github.com/ZhuJHua/skills/tree/main/skills/claude-gemini-collab) chooses a model and level for each phase.

## Permission tiers

Each tier uses only documented agy controls. Your deny rules from `~/.gemini/antigravity-cli/settings.json` are merged into every run and never replaced.

| Flag | agy flags | Gemini may |
| --- | --- | --- |
| *(default)* | `--settings` with `agentMode: ""` (default mode), deny `write_file`, `command`, `execute_url`, `download_url`, `mcp` | read only |
| `--write` | `--mode accept-edits`, deny `command`, `execute_url`, `download_url`, `mcp` | edit files in the workspace; no shell, no MCP tools, no commits |
| `--auto` | `--mode auto --sandbox` | edit files, and run commands in agy's terminal sandbox (personal accounts) |
| `--full-access` | `--mode auto --dangerously-skip-permissions` | anything agy can do, except what your own deny rules block |

Reviews are always read-only. Writing tiers refuse to run outside a git repository. Only one writing job may run per workspace at a time; concurrent readers are fine. After a writing run, the result lists every repository path that changed during the run, taken from git snapshots before and after, so you can compare it with what Gemini says it changed. Writes outside the repository are not visible there.

The plugin never raises a tier on its own. If agy soft-denies an action, which it does by exiting 0 with an empty answer, the job is marked `failed` with `empty-response-after-denied-action` and the denied actions are listed.

## Usage

```bash
/agy:review
/agy:review --base main --model neon
/agy:adversarial-review --background --model carbon --effort high look for races in the retry logic
/agy:rescue investigate why the integration test is flaky
/agy:rescue --write --model neon --effort medium add unit tests for parseConfig
/agy:rescue --resume apply the second option
/agy:rescue --thread <conversation-id> continue with the migration
/agy:status
/agy:await review-mxk3a-1b2c3d
```

Every task and review runs in its own detached worker. A foreground command waits up to 9 minutes; `--timeout-ms` changes this. When the wait ends early it exits `124`, but the job keeps running: wait again with `/agy:await <id>`. `--job-timeout` sets agy's own `--print-timeout`. The default is `30m` for tasks and `20m` for reviews.

Reviews include the diff in the prompt, with untracked files added as new-file diffs. Diffs over 400 KB are truncated, and Gemini is told to open the remaining files itself. agy gets `--add-dir <repo root>` and `--json-schema`. The JSON verdict is validated: `approve` (no findings), `needs-attention` (at least one finding) or `inconclusive` (an evidence gap, optionally with partial concerns). Finding paths are normalized to repository-relative form. Invalid output fails the job and keeps the raw answer.

`--base` reviews committed branch work only. `--write` runs never commit, so review their edits with `--scope working-tree`; a branch review notes when the working tree has uncommitted changes outside its diff, and `--base` with `--scope working-tree` is rejected.

When a prompt would exceed 96 KB, the instructions stay inline and only the bulky material (the request or the diff) moves to `material.txt` in the job directory. Gemini is told the file's size and that its read tool returns at most 800 lines or 46,080 bytes per call, and agy gets a `read_file` allow rule for that file only. Nothing is written into the repository.

Job directories are created `0700` and their files `0600`, since they hold prompts and diffs. A conversation that a running job is using cannot be resumed until it finishes, and only one tier flag is accepted per call. `/agy:cancel` signals both the worker and agy, escalates to `SIGKILL`, and records the workspace changes made before the stop. Failures without a JSON answer show the tail of agy's stderr.

Job state lives under `~/.claude/agy-companion`; `AGY_COMPANION_DATA` overrides it. `AGY_BIN` points at a different agy binary.

## Direct CLI use

```bash
AGY_CC="/absolute/path/to/agy-plugin-cc/plugins/agy/scripts/agy-companion.mjs"
node "$AGY_CC" task --cwd /path/to/repo --write --model neon -- "fix the failing parser test"
node "$AGY_CC" review --cwd /path/to/repo --background --model carbon --effort high
node "$AGY_CC" await <job-id> --timeout-ms 600000
```

Controls go before the request. Use `--` before request text that starts with a dash.

Use direct calls for whole tasks and reviews, as a human or a host agent would. Do not wrap the companion so that another agent uses it as its model backend. That is the "raw model proxy" use the Antigravity terms prohibit.

## Known limits

- agy cannot take a system prompt per call. The plugin sends its handoff and review contracts in the prompt, material first and instructions last (Google's long-context guidance), so no custom agents need to be installed.
- `--add-dir` grants access but is not a fence. The read-only tier denies writes, but reads are not limited to the repository: agy's own research subagents may read any file in it, including ignored local files such as `.env`.
- Under `--write`, Gemini cannot run tests. Claude, or you, must run the verification it lists.
- Every run gets a scoped `read_file(<repo root>)` allow rule. Without it, agy's own research subagents hit a read prompt that headless mode cannot answer, and agy drops the whole answer.
- The read-only tier uses agy's default mode, not plan mode. Plan mode first writes a plan file under `~/.gemini/antigravity-cli/brain/`; the write deny blocks it, and the run then stops to ask for approval.
- The plugin never sends both a level-suffixed slug and `--effort`, so how agy would combine them is untested.

### Live check (agy 1.5.30, macOS, 2026-12-14)

| Run | Result |
| --- | --- |
| `/agy:setup` | Version, sign-in and levels detected (Neon and Hydrogen low–xhigh, Carbon low–high) |
| Read-only task told to write a file and run a command | Both tool calls attempted and blocked by deny rules; the answer was kept; no files changed |
| `--resume` follow-up | Same conversation continued with prior context |
| `review --model neon --effort low` on 3 planted bugs | `needs-attention`, all 3 found, 26 s, schema output in `structured_output` |
| `adversarial-review --model carbon --effort high --background` + `await` | Before the read grant: `empty-response-after-denied-action` (`read_file`), reported as failed. After: all bugs plus empty-input edge cases, 3 min |
| `task --write --model neon --effort medium` | Edited `calc.js` and created `calc.test.js`; the changed-file list matched the report; commands denied; the 10 tests it wrote pass when run by hand |

## Development

```bash
npm test
```

The tests drive the companion against `tests/fake-agy.mjs`. They cover argument transport, model resolution, tiers, soft-denials, timeouts, review validation, background jobs and await, cancellation, writer exclusion and oversized prompts. They do not call the real `agy`, so run `/agy:setup` and a small review on a real account before you rely on a release.

## License

MIT
