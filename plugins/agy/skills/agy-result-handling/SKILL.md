---
name: agy-result-handling
description: Relay agy (Gemini) results, background launches, wait limits, denied actions and failures accurately.
user-invocable: false
---

# agy results

Relay companion output unchanged when required. Preserve verdicts, findings, uncertainty, workspace changes, denied actions, verification limits, job and conversation IDs, paths, errors and resume commands. The recorded job status is authoritative.

- A background launch reports queued or running work. When the workflow depends on it, use `/agy:await <job-id>`. Exit 124 means only the wait ended; wait again or continue other work, and never cancel without the user's explicit request.
- agy exits 0 even when a headless permission was soft-denied. The companion turns an empty answer into `empty-response…` and lists denied actions. Report that the work needing those actions did not happen. Do not re-run with a higher tier unless the user selects it.
- Write-tier runs cannot execute commands or commit. Their tests and checks have not run: run them yourself, or say they are unverified. Review their edits with `--scope working-tree`, never with `--base` alone.
- A failure without a JSON answer shows agy's stderr tail; relay it rather than guessing the cause.
- `Workspace changes` come from git snapshots before and after the run. Compare them with what Gemini says it changed, and point out undeclared edits first. Writes outside the repository are not visible there.
- A review clears its scope only when completed with `approve`. Investigate `needs-attention` findings. `inconclusive` is an evidence gap even when it lists partial concerns; report it, and invalid or failed reviews, as gaps.
- Do not turn a failed or cancelled job into success, invent a Gemini answer, or swap in an implementation nobody asked for. Missing setup or sign-in goes to `/agy:setup`.
