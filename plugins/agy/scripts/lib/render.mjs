// Human-readable rendering of jobs and results.

function duration(seconds) {
  if (seconds === undefined || seconds === null || Number.isNaN(seconds)) return "?";
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

function elapsed(job) {
  const start = Date.parse(job.startedAt ?? job.createdAt);
  const end = job.finishedAt ? Date.parse(job.finishedAt) : Date.now();
  return duration((end - start) / 1000);
}

function usageLine(usage) {
  if (!usage) return null;
  const parts = [];
  if (usage.input_tokens !== undefined) parts.push(`in ${usage.input_tokens}`);
  if (usage.cache_read_tokens) parts.push(`cached ${usage.cache_read_tokens}`);
  if (usage.output_tokens !== undefined) parts.push(`out ${usage.output_tokens}`);
  if (usage.thinking_tokens !== undefined) parts.push(`thinking ${usage.thinking_tokens}`);
  return parts.length ? `Tokens: ${parts.join(" / ")}` : null;
}

export function modelLabel(job) {
  const model = job.model?.model ?? "agy default";
  const effort = job.model?.effortFlag ? ` (--effort ${job.model.effortFlag})` : "";
  return `${model}${effort}`;
}

function recovery(job, paths) {
  const lines = [];
  if (job.conversationId && job.kind === "task") {
    lines.push(`Continue: /agy:rescue --thread ${job.conversationId} <instruction>  (direct: agy --conversation ${job.conversationId})`);
  }
  lines.push(`Result: ${paths.result}`);
  lines.push(`Log: ${paths.log}`);
  return lines;
}

function renderChanges(result) {
  const changes = result?.workspaceChanges;
  if (!changes) return [];
  const lines = ["", "### Workspace changes during this run (git)"];
  if (changes.changed.length === 0) lines.push("- None detected inside the repository.");
  for (const item of changes.changed) lines.push(`- ${item.file} — ${item.change}`);
  if (changes.headMoved) lines.push("- HEAD moved during the run.");
  lines.push("_Changes are attributed by timing; edits by other tools during the run would also appear. Writes outside the repository are not visible here._");
  return lines;
}

function renderDenied(result) {
  const denied = result?.deniedActions ?? [];
  if (denied.length === 0) return [];
  return [
    "",
    "### Denied tool actions",
    ...denied.map((item) => `- ${item.display_name ?? item.action ?? JSON.stringify(item)}${item.action ? ` (${item.action})` : ""}`),
    "_agy soft-denies actions this tier does not allow; the work that needed them was not done._"
  ];
}

export function renderReview(review) {
  const lines = [`**Verdict: ${review.verdict}**`, "", review.summary.trim()];
  if (review.findings.length) {
    lines.push("", "### Findings");
    review.findings.forEach((finding, index) => {
      const range = finding.line_start ? `:${finding.line_start}${finding.line_end && finding.line_end !== finding.line_start ? `-${finding.line_end}` : ""}` : "";
      const confidence = typeof finding.confidence === "number" ? ` (confidence ${finding.confidence})` : "";
      lines.push(`${index + 1}. [${finding.severity}] ${finding.title} — ${finding.file}${range}${confidence}`);
      lines.push(`   ${finding.body.trim().replace(/\n/g, "\n   ")}`);
      if (finding.recommendation) lines.push(`   Recommendation: ${finding.recommendation.trim()}`);
    });
  }
  if (review.next_steps?.length) {
    lines.push("", "### Next steps", ...review.next_steps.map((step) => `- ${step}`));
  }
  return lines;
}

export function renderResult(job, result, paths) {
  const head = `## agy ${job.kind} ${job.id} — ${job.status}${result?.review ? ` (${result.review.verdict})` : ""}`;
  const meta = [`Model: ${modelLabel(job)} · Tier: ${job.tierLabel ?? job.tier} · Elapsed: ${elapsed(job)}`];
  if (job.target) meta.push(`Target: ${job.target}`);
  const usage = usageLine(result?.envelope?.usage);
  if (usage) meta.push(usage);
  if (job.conversationId) meta.push(`Conversation: ${job.conversationId}`);
  const lines = [head, "", ...meta, ""];

  if (job.status !== "completed") {
    lines.push(`**Outcome: ${job.status}** — ${job.error ?? result?.error ?? "no reason recorded"}`);
    const hint = hintFor(`${job.error ?? result?.error ?? ""}\n${result?.stderrTail ?? ""}`);
    if (hint) lines.push(hint);
    if (result?.response?.trim()) lines.push("", "### Partial or raw agy output", "", result.response.trim());
    else if (result?.stderrTail) lines.push("", "### agy stderr (tail)", "", "```text", result.stderrTail, "```");
  } else if (result?.review) {
    lines.push(...renderReview(result.review));
  } else {
    lines.push(result?.response?.trim() || "(empty response)");
  }
  lines.push(...renderDenied(result), ...renderChanges(result), "", ...recovery(job, paths));
  return lines.join("\n");
}

export function hintFor(reason = "") {
  if (!reason) return null;
  if (reason.includes("agy-not-found")) return "Install the Antigravity CLI from https://antigravity.google, then run /agy:setup.";
  if (reason.includes("authentication-required")) return "Sign in once interactively: run `!agy` (or `!agy login`) in Claude Code, then retry.";
  if (reason.includes("print-timeout")) return "agy hit its --print-timeout. Retry with a longer --job-timeout, a lower --effort, or a narrower request.";
  if (reason.includes("empty-response")) return "agy returned no output. A headless permission prompt was probably soft-denied (see denied actions and the log). Choose the tier the work needs explicitly; the plugin never escalates on its own.";
  if (reason.includes("invalid-output")) return "agy answered but not with a valid review object. The raw response is kept below; treat the review as incomplete.";
  if (/quota|RESOURCE_EXHAUSTED|\b429\b|rate limit/i.test(reason)) return "Quota or rate limit: wait, check `agy usage`, or retry later. The plugin does not retry on its own.";
  if (/invalid model|unknown model|model selection/i.test(reason)) return "Run `agy models` (or /agy:setup) to see the slugs this account offers.";
  if (/conversation/i.test(reason) && /not found|invalid/i.test(reason)) return "The agy conversation could not be resumed. Start fresh with --fresh.";
  return null;
}

export function renderStatusTable(jobs) {
  if (jobs.length === 0) return "No agy jobs recorded for this workspace.";
  const lines = ["| Job | Kind | Status | Model | Tier | Elapsed | Request |", "| --- | --- | --- | --- | --- | --- | --- |"];
  for (const job of jobs) {
    const summary = String(job.summary ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").slice(0, 60);
    lines.push(`| ${job.id} | ${job.kind} | ${job.status} | ${job.model?.model ?? "default"} | ${job.tier} | ${elapsed(job)} | ${summary} |`);
  }
  return lines.join("\n");
}

export function renderLaunch(job, paths) {
  return [
    `agy ${job.kind} ${job.id} launched in the background (${modelLabel(job)}, tier ${job.tier}).`,
    `Await: /agy:await ${job.id}`,
    `Status: /agy:status ${job.id}`,
    `Cancel (only if asked): /agy:cancel ${job.id}`,
    `Log: ${paths.log}`
  ].join("\n");
}
