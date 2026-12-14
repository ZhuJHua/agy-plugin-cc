---
name: agy-prompting
description: Shape a Gemini (agy) delegation request when its outcome, scope or verification needs clarifying.
user-invocable: false
---

# Gemini delegation

Preserve a complete request as written. When shaping helps, carry forward only facts the user or conversation already supplied:

- **Outcome:** the result wanted, plus the agreed plan and acceptance criteria when there is one.
- **Context:** relevant paths, observed failures and decisions Gemini would not otherwise have. Let it inspect the repository itself.
- **Constraints:** scope, compatibility and action boundaries. A plan or diagnosis request does not authorize edits.
- **Verification:** the checks that prove success. Under `--write` Gemini cannot run them, so ask it to list exact commands; Claude runs them.

Gemini 4 specifics (from Google's prompting guidance):

- It thinks on its own: choose depth with `--effort`, not with "think step by step". Sampling knobs (temperature, top-p) are fixed and not exposed.
- Put long material first and the question or instruction last. Use consistent Markdown headings or XML-style tags as delimiters.
- State the output format and verbosity explicitly when it matters.
- For agentic work, ask it to read before writing, separate low-risk reads from risky writes, and change approach rather than repeat a failed step.

Do not invent requirements, paths, evidence or permissions. Leave model, effort and tier to the runtime skill. The companion adds its own handoff and review contracts; do not paste them into every request.
