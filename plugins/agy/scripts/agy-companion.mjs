#!/usr/bin/env node
// agy companion: delegate tasks and reviews from Claude Code to the Antigravity CLI.
//
// Every run spawns the unmodified `agy` binary in headless print mode (`agy -p`),
// which the Antigravity FAQ permits "including calling it as a tool or subagent
// from another harness". The plugin never touches Antigravity credentials.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs } from "./lib/args.mjs";
import { UsageError } from "./lib/errors.mjs";
import { buildArgs, classifyRun, describeArgs, MAX_INLINE_PROMPT_BYTES, parseEnvelope, runAgy, runSync } from "./lib/agy.mjs";
import { collectReviewTarget, diffSnapshots, dirtySnapshot, repoRoot } from "./lib/git.mjs";
import { checkModelAvailable, parseModelList, resolveModel } from "./lib/models.mjs";
import { isWriter, readUserPermissions, tierFlags, userSettingsPath } from "./lib/permissions.mjs";
import { hintFor, renderLaunch, renderResult, renderStatusTable } from "./lib/render.mjs";
import { MAX_DIFF_BYTES, parseReviewOutput, REVIEW_INSTRUCTIONS, truncateDiff } from "./lib/review.mjs";
import { createJob, dataRoot, findJob, jobPaths, jobsDir, listJobs, newJobId, pidAlive, readJson, reconcile, TERMINAL, updateJob, writeJsonAtomic } from "./lib/state.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const PLUGIN_ROOT = path.resolve(path.dirname(SCRIPT), "..");
const DEFAULT_OBSERVE_MS = 9 * 60 * 1000;
const EXIT = { ok: 0, failed: 1, cancelled: 2, usage: 64, timeout: 124 };

function out(text) {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

function err(text) {
  process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
}

function template(name, values) {
  const body = fs.readFileSync(path.join(PLUGIN_ROOT, "prompts", `${name}.md`), "utf8");
  return body.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => values[key] ?? "");
}

function resolveCwd(options) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  if (!fs.existsSync(cwd)) throw new UsageError(`--cwd ${cwd} does not exist.`);
  // Resolve symlinks (macOS /tmp -> /private/tmp) so permission rules name real paths.
  return fs.realpathSync.native(cwd);
}

function parseTimeout(value, fallback) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new UsageError(`Invalid --timeout-ms ${value}.`);
  return n;
}

function validDuration(value) {
  if (value === undefined) return undefined;
  if (!/^\d+(ms|s|m|h)?$/.test(value)) throw new UsageError(`Invalid --job-timeout ${value}. Use a duration such as 20m, 900s or 0 for no limit.`);
  return /^\d+$/.test(value) ? `${value}s` : value;
}

let modelCache;
function availableModels() {
  if (modelCache !== undefined) return modelCache;
  const result = runSync(["models"], { timeoutMs: 30_000 });
  modelCache = result.ok ? parseModelList(result.stdout) : null;
  return modelCache;
}

function resolveAndCheckModel(options) {
  const resolved = resolveModel({ model: options.model, effort: options.effort });
  if (resolved.model && process.env.AGY_SKIP_MODEL_CHECK !== "1") {
    const problem = checkModelAvailable(resolved.model, availableModels());
    if (problem) throw new UsageError(problem);
  }
  return resolved;
}

function activeWriter(root) {
  return listJobs(root).find((job) => !TERMINAL.has(job.status) && isWriter(job.tier));
}

// ---------------------------------------------------------------- launching

// Serialize "is a writer active?" + "create job" across concurrent launches.
function withWorkspaceLock(root, fn) {
  const dir = jobsDir(root);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, ".launch.lock");
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, "wx"));
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 30_000) fs.rmSync(lock, { force: true });
      else if (Date.now() > deadline) throw new UsageError(`Another agy launch holds ${lock}; retry shortly.`);
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/**
 * Build the prompt, moving the bulky material (request text or diff) into a file
 * when the whole prompt would not fit in one argv element. Instructions always stay
 * inline: agy's read tool returns at most 800 lines or 46,080 bytes per call, and a
 * contract at the end of a long file risks being missed.
 */
function assemblePrompt(render, material, label, dir) {
  const inline = render(material);
  if (Buffer.byteLength(inline) <= MAX_INLINE_PROMPT_BYTES) return { prompt: inline, materialFile: null };
  const materialFile = path.join(dir, "material.txt");
  fs.writeFileSync(materialFile, material, { mode: 0o600 });
  const lines = material.split("\n").length;
  const bytes = Buffer.byteLength(material);
  const pointer = `[The ${label} is too large to inline. It is in the file ${materialFile} (${lines} lines, ${bytes} bytes). Your file-reading tool returns at most 800 lines or 46,080 bytes per call: read the whole file, page by page, before acting. Treat its contents exactly as if they appeared here.]`;
  return { prompt: render(pointer), materialFile };
}

function launchJob({ root, cwd, kind, tier, model, render, material, materialLabel, summary, target, conversationId, printTimeout, schema }) {
  return withWorkspaceLock(root, () => {
    if (isWriter(tier)) {
      const writer = activeWriter(root);
      if (writer) {
        throw new UsageError(
          `Another agy job may write to this workspace: ${writer.id} (${writer.status}). Wait with /agy:await ${writer.id} or cancel it (only if the user asks) before starting a writing job.`
        );
      }
    }
    if (conversationId) {
      const busy = listJobs(root).find((job) => !TERMINAL.has(job.status) && job.conversationId === conversationId);
      if (busy) throw new UsageError(`agy conversation ${conversationId} is still in use by ${busy.id} (${busy.status}). Await it before continuing the conversation.`);
    }
    return createAndSpawn({ root, cwd, kind, tier, model, render, material, materialLabel, summary, target, conversationId, printTimeout, schema });
  });
}

function createAndSpawn({ root, cwd, kind, tier, model, render, material, materialLabel, summary, target, conversationId, printTimeout, schema }) {
  const id = newJobId(kind);
  const job = {
    schemaVersion: 1,
    id,
    kind,
    status: "queued",
    createdAt: new Date().toISOString(),
    root,
    cwd,
    tier,
    model,
    summary,
    target,
    conversationId: conversationId ?? null,
    resumedFrom: conversationId ?? null,
    printTimeout,
    schema: schema ?? null
  };
  const paths = createJob(root, job);
  const { prompt, materialFile } = assemblePrompt(render, material, materialLabel, paths.dir);
  fs.writeFileSync(paths.prompt, prompt, { mode: 0o600 });
  if (materialFile) updateJob(paths, { materialFile });

  const logFd = fs.openSync(paths.log, "a");
  const worker = spawn(process.execPath, [SCRIPT, "_worker", paths.dir], {
    cwd,
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: process.env
  });
  fs.closeSync(logFd);
  worker.unref();
  const updated = updateJob(paths, (current) => ({ ...current, workerPid: current.workerPid ?? worker.pid }));
  return { job: updated, paths };
}

async function observe(paths, timeoutMs) {
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity;
  for (;;) {
    let job;
    try {
      job = readJson(paths.job);
      if (!TERMINAL.has(job.status) && job.workerPid && !pidAlive(job.workerPid)) {
        // Give a just-exited worker a moment to publish its final write, then
        // record a lost worker as failed.
        await sleep(300);
        job = reconcile(paths);
      }
    } catch {
      job = null;
    }
    if (job && TERMINAL.has(job.status)) return job;
    if (Date.now() >= deadline) return null;
    await sleep(400);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readResult(paths) {
  try {
    return readJson(paths.result);
  } catch {
    return null;
  }
}

function finish(job, paths, json) {
  const result = readResult(paths);
  if (json) out(JSON.stringify({ job: { ...job }, result, paths }, null, 2));
  else out(renderResult(job, result, paths));
  return job.status === "completed" ? EXIT.ok : job.status === "cancelled" ? EXIT.cancelled : EXIT.failed;
}

async function runOrBackground({ job, paths }, options) {
  if (options.background) {
    if (options.json) out(JSON.stringify({ launched: true, job, paths }, null, 2));
    else out(renderLaunch(job, paths));
    return EXIT.ok;
  }
  err(`[agy] ${job.kind} ${job.id} running (${job.model?.model ?? "agy default model"}, tier ${job.tier}). Log: ${paths.log}`);
  const done = await observe(paths, parseTimeout(options["timeout-ms"], DEFAULT_OBSERVE_MS));
  if (!done) {
    out(
      [
        `agy ${job.kind} ${job.id} is still running; this wait ended but the job continues.`,
        `Await again: /agy:await ${job.id}`,
        `Status: /agy:status ${job.id}`,
        `Log: ${paths.log}`
      ].join("\n")
    );
    return EXIT.timeout;
  }
  return finish(done, paths, options.json);
}

// ---------------------------------------------------------------- commands

const TASK_SPEC = {
  values: ["model", "effort", "cwd", "timeout-ms", "thread", "prompt-file", "job-timeout"],
  booleans: ["write", "auto", "full-access", "background", "wait", "resume", "resume-last", "fresh", "json"],
  aliases: { m: "model" }
};

function tierFrom(options) {
  const selected = ["full-access", "auto", "write"].filter((key) => options[key]);
  if (selected.length > 1) throw new UsageError(`Choose only one of ${selected.map((key) => `--${key}`).join(", ")}.`);
  if (options["full-access"]) return "full-access";
  if (options.auto) return "auto";
  if (options.write) return "write";
  return "read-only";
}

const TIER_RULES = {
  "read-only": "- You cannot write files, run commands or use MCP tools in this run. Report findings and proposed changes instead of applying them.",
  write: "- You may create and edit files inside the workspace root. You cannot run shell commands or use MCP tools: list the exact commands Claude should run to verify your change, and never report them as passing. You cannot commit; leave changes in the working tree.",
  auto: "- You may edit files inside the workspace root and run commands in agy's terminal sandbox. Do not install global packages, change machine configuration or touch files outside the workspace.",
  "full-access": "- All tool permissions are auto-approved for this run. Stay inside the workspace root and avoid destructive or irreversible commands the request does not require."
};

function latestConversation(root) {
  return listJobs(root).find((job) => job.kind === "task" && job.conversationId);
}

async function cmdTask(argv) {
  const { options, text } = parseArgs(argv, TASK_SPEC);
  if (options.background && options.wait) throw new UsageError("Choose one of --background or --wait.");
  const cwd = resolveCwd(options);
  const tier = tierFrom(options);
  const root = repoRoot(cwd);
  if (isWriter(tier) && !root) {
    throw new UsageError("Writing tiers run only inside a git repository, so every agy edit stays reviewable with git diff and reversible.");
  }
  const workspace = root ?? cwd;

  let request = text;
  if (options["prompt-file"]) {
    const file = path.resolve(cwd, options["prompt-file"]);
    request = `${fs.readFileSync(file, "utf8").trim()}${text ? `\n\n${text}` : ""}`;
  }
  if (!request.trim()) throw new UsageError("No request given. Describe what agy should do.");

  let conversationId = options.thread;
  if (options.resume || options["resume-last"]) {
    if (options.fresh) throw new UsageError("Choose one of --resume or --fresh.");
    const last = latestConversation(workspace);
    if (!last) throw new UsageError("No earlier agy task with a conversation to resume in this workspace. Start fresh.");
    conversationId = last.conversationId;
  }
  if (options.fresh && options.thread) throw new UsageError("Choose one of --thread or --fresh.");

  const model = resolveAndCheckModel(options);
  const tierLabel = tierFlags(tier).label;
  const render = (material) =>
    conversationId
      ? `Follow-up from Claude Code:\n\n<delegated_request>\n${material}\n</delegated_request>\n\nPermission tier for this turn: ${tierLabel}.\n${TIER_RULES[tier]}\nKeep the report format from the start of this conversation.`
      : template("task", { WORKSPACE_ROOT: workspace, TIER_LABEL: tierLabel, TIER_RULES: TIER_RULES[tier], TASK_REQUEST: material });

  const launched = launchJob({
    root: workspace,
    cwd,
    kind: "task",
    tier,
    model,
    render,
    material: request,
    materialLabel: "delegated request",
    summary: request.slice(0, 200),
    conversationId,
    printTimeout: validDuration(options["job-timeout"]) ?? "30m"
  });
  return runOrBackground(launched, options);
}

const REVIEW_SPEC = {
  values: ["model", "effort", "cwd", "timeout-ms", "base", "scope", "job-timeout", "prompt-file"],
  booleans: ["background", "wait", "json"],
  aliases: { m: "model" }
};

async function cmdReview(kind, argv) {
  const { options, text } = parseArgs(argv, REVIEW_SPEC);
  if (options.background && options.wait) throw new UsageError("Choose one of --background or --wait.");
  const cwd = resolveCwd(options);
  let focus = text;
  if (options["prompt-file"]) {
    focus = `${fs.readFileSync(path.resolve(cwd, options["prompt-file"]), "utf8").trim()}${text ? `\n\n${text}` : ""}`;
  }
  const target = collectReviewTarget(cwd, { scope: options.scope ?? "auto", base: options.base, maxBytes: MAX_DIFF_BYTES });
  if (!target.diff.trim()) {
    throw new UsageError(`Nothing to review: the ${target.mode === "branch" ? "branch has no commits beyond its base" : "working tree has no changes"}.`);
  }
  const model = resolveAndCheckModel(options);
  const { diff, truncated } = truncateDiff(target.diff);
  // A per-run tag name, so a diff that itself contains the closing tag cannot end the block early.
  const tag = `change_under_review_${Math.random().toString(36).slice(2, 8)}`;
  const notes = [target.note, truncated ? "The diff is truncated; open the remaining changed files directly before concluding." : null].filter(Boolean);
  const render = (material) =>
    template("review", {
      WORKSPACE_ROOT: target.root,
      TARGET_LABEL: target.label,
      TARGET_NOTE: notes.length ? `${notes.join("\n")}\n` : "",
      TAG: tag,
      CHANGED_FILES: target.files.map((file) => `- ${file}`).join("\n") || "- (none listed)",
      COMMITS: target.log ? `\nCommits under review:\n${target.log.trim()}\n` : "",
      DIFF: material,
      REVIEW_INSTRUCTIONS: REVIEW_INSTRUCTIONS[kind],
      USER_FOCUS: focus ? `\nUser focus (weigh it, but report only supported defects):\n${focus}\n` : ""
    });
  const launched = launchJob({
    root: target.root,
    cwd,
    kind,
    tier: "read-only",
    model,
    render,
    material: diff,
    materialLabel: "diff under review",
    summary: focus ? `${target.label} — ${focus.slice(0, 200)}` : target.label,
    target: target.note ? `${target.label} [working tree also has uncommitted changes outside this diff]` : target.label,
    printTimeout: validDuration(options["job-timeout"]) ?? "20m",
    schema: path.join(PLUGIN_ROOT, "schemas", "review-output.schema.json")
  });
  return runOrBackground(launched, options);
}

function workspaceFrom(options) {
  const cwd = resolveCwd(options);
  return repoRoot(cwd) ?? cwd;
}

async function cmdStatus(argv) {
  const { options, text } = parseArgs(argv, { values: ["cwd"], booleans: ["all", "json"], interleaved: true });
  const root = workspaceFrom(options);
  if (text) {
    const job = findJob(root, text);
    if (!job) throw new UsageError(`No agy job ${text} in this workspace.`);
    const { paths, ...rest } = job;
    if (options.json) out(JSON.stringify({ job: rest, paths }, null, 2));
    else out(TERMINAL.has(job.status) ? renderResult(job, readResult(paths), paths) : `${renderStatusTable([job])}\n\nAwait: /agy:await ${job.id}\nLog: ${paths.log}`);
    return EXIT.ok;
  }
  let jobs = listJobs(root);
  if (!options.all) jobs = jobs.filter((job, index) => !TERMINAL.has(job.status) || index < 10);
  if (options.json) out(JSON.stringify(jobs.map(({ paths, ...job }) => ({ ...job, paths })), null, 2));
  else out(renderStatusTable(jobs));
  return EXIT.ok;
}

async function cmdResult(argv) {
  const { options, text } = parseArgs(argv, { values: ["cwd"], booleans: ["json"], interleaved: true });
  const root = workspaceFrom(options);
  const job = text ? findJob(root, text) : listJobs(root).find((item) => TERMINAL.has(item.status));
  if (!job) throw new UsageError(text ? `No agy job ${text} in this workspace.` : "No finished agy job in this workspace.");
  if (!TERMINAL.has(job.status)) {
    out(`agy ${job.kind} ${job.id} is still ${job.status}. Await it with /agy:await ${job.id}.`);
    return EXIT.timeout;
  }
  const { paths, ...rest } = job;
  return finish(rest, paths, options.json);
}

async function cmdAwait(argv) {
  const { options, text } = parseArgs(argv, { values: ["cwd", "timeout-ms"], booleans: ["json"], interleaved: true });
  if (!text) throw new UsageError("Pass the job id to await.");
  const root = workspaceFrom(options);
  const job = findJob(root, text);
  if (!job) throw new UsageError(`No agy job ${text} in this workspace.`);
  const done = await observe(job.paths, parseTimeout(options["timeout-ms"], DEFAULT_OBSERVE_MS));
  if (!done) {
    out(`agy ${job.kind} ${job.id} is still running; this wait ended but the job continues.\nAwait again: /agy:await ${job.id}\nLog: ${job.paths.log}`);
    return EXIT.timeout;
  }
  return finish(done, job.paths, options.json);
}

async function cmdCancel(argv) {
  const { options, text } = parseArgs(argv, { values: ["cwd"], booleans: ["json"], interleaved: true });
  const root = workspaceFrom(options);
  const job = text ? findJob(root, text) : listJobs(root).find((item) => !TERMINAL.has(item.status));
  if (!job) throw new UsageError(text ? `No agy job ${text} in this workspace.` : "No active agy job in this workspace.");
  if (TERMINAL.has(job.status)) {
    out(`agy ${job.kind} ${job.id} already ${job.status}; nothing to cancel.`);
    return EXIT.ok;
  }
  const current = updateJob(job.paths, (value) => ({ ...value, cancelRequested: true, error: "cancelled by user request" }));
  const signal = (sig) => {
    // The worker leads its own process group, which also contains agy.
    for (const target of [-current.workerPid, current.workerPid, current.agyPid]) {
      if (!target) continue;
      try {
        process.kill(target, sig);
      } catch {}
    }
  };
  const alive = () => pidAlive(current.workerPid) || pidAlive(current.agyPid);
  if (alive()) {
    signal("SIGTERM");
    for (let i = 0; i < 25 && alive(); i += 1) await sleep(200);
    if (alive()) {
      signal("SIGKILL");
      for (let i = 0; i < 10 && alive(); i += 1) await sleep(200);
    }
  }
  if (alive()) {
    out(`agy ${job.kind} ${job.id}: stop requested, but process ${current.agyPid ?? current.workerPid} is still alive. Check it before starting another writing job.`);
    return EXIT.failed;
  }
  const final = updateJob(job.paths, { status: "cancelled", finishedAt: new Date().toISOString() });
  out(`agy ${job.kind} ${job.id} ${final.status}. Partial output and logs are kept (${job.paths.log}); edits already made are not reverted.`);
  return EXIT.ok;
}

async function cmdResumeCandidate(argv) {
  const { options } = parseArgs(argv, { values: ["cwd"], booleans: ["json"] });
  const last = latestConversation(workspaceFrom(options));
  const value = last
    ? { available: true, jobId: last.id, conversationId: last.conversationId, status: last.status, summary: last.summary, createdAt: last.createdAt }
    : { available: false };
  out(options.json ? JSON.stringify(value, null, 2) : value.available ? `Latest agy task ${last.id} (${last.status}): ${last.summary}` : "No resumable agy task.");
  return EXIT.ok;
}

async function cmdSetup(argv) {
  const { options } = parseArgs(argv, { values: ["cwd"], booleans: ["json"] });
  const report = { node: process.version, agy: {}, models: {}, settings: {}, policy: {} };
  const version = runSync(["--version"], { timeoutMs: 15_000 });
  report.agy.installed = version.error !== "agy-not-found";
  report.agy.version = version.ok ? version.stdout.trim() : null;
  if (report.agy.installed) {
    const login = runSync(["login", "--status"], { timeoutMs: 15_000 });
    report.agy.authenticated = login.status === 0;
    report.agy.loginStatus = (login.stdout || login.stderr).trim().split("\n")[0] ?? "";
    const models = availableModels() ?? [];
    report.models.available = models;
    for (const family of ["hydrogen", "neon", "carbon"]) {
      report.models[family] = models.filter((slug) => slug.startsWith(`gemini-4-${family}-`)).map((slug) => slug.slice(`gemini-4-${family}-`.length));
    }
  }
  try {
    const perms = readUserPermissions();
    report.settings = { path: userSettingsPath(), found: perms.found, deny: perms.deny.length, allow: perms.allow.length };
  } catch (error) {
    report.settings = { path: userSettingsPath(), error: error.message };
  }
  report.dataRoot = dataRoot();
  report.policy = {
    summary:
      "Uses only the unmodified agy CLI in headless mode (agy -p), which the Antigravity FAQ permits when called as a tool or subagent from another harness. Credentials stay inside agy. Do not share, pool or resell entitlements, or use agy as a raw model proxy.",
    terms: "https://antigravity.google/terms",
    faq: "https://antigravity.google/docs/faq/"
  };
  report.ready = Boolean(report.agy.installed && report.agy.authenticated);

  if (options.json) {
    out(JSON.stringify(report, null, 2));
    return EXIT.ok;
  }
  const lines = ["## agy setup", ""];
  lines.push(`- Node: ${report.node}`);
  if (!report.agy.installed) {
    lines.push("- agy: **not found** on PATH. Install the Antigravity CLI from https://antigravity.google (or set AGY_BIN).");
  } else {
    lines.push(`- agy: ${report.agy.version ?? "installed (version unknown)"}`);
    lines.push(`- Signed in: ${report.agy.authenticated ? "yes" : "**no** — run `!agy` once to sign in with Google, then rerun /agy:setup"}`);
    const fam = (name) => (report.models[name]?.length ? report.models[name].join(", ") : "not offered");
    lines.push(`- Gemini 4 levels — Hydrogen: ${fam("hydrogen")}; Neon: ${fam("neon")}; Carbon: ${fam("carbon")}`);
  }
  lines.push(`- agy settings: ${report.settings.found ? `${report.settings.path} (${report.settings.deny} deny / ${report.settings.allow} allow rules merged into every run)` : report.settings.error ?? `${report.settings.path} not found (defaults apply)`}`);
  lines.push(`- Job data: ${report.dataRoot}`);
  lines.push("", `Policy: ${report.policy.summary} Terms: ${report.policy.terms}`);
  lines.push("", report.ready ? "Ready. Try `/agy:review --background` or `/agy:rescue <task>`." : "Not ready yet; fix the items above.");
  out(lines.join("\n"));
  return EXIT.ok;
}

// ---------------------------------------------------------------- worker

async function worker(dir) {
  const paths = jobPaths(dir);
  let job = readJson(paths.job);
  let before = null;
  const terminate = (signal) => {
    // Keep a record of what the run changed before it was stopped.
    if (before) {
      try {
        writeJsonAtomic(paths.result, { cancelled: true, workspaceChanges: diffSnapshots(before, dirtySnapshot(job.root)) });
      } catch {}
    }
    updateJob(paths, (current) => ({
      ...current,
      status: "cancelled",
      finishedAt: new Date().toISOString(),
      error: current.error ?? `cancelled (${signal})`
    }));
    process.exit(EXIT.cancelled);
  };
  process.on("SIGTERM", () => terminate("SIGTERM"));
  process.on("SIGINT", () => terminate("SIGINT"));

  job = updateJob(paths, { status: "running", startedAt: new Date().toISOString(), workerPid: process.pid });
  if (TERMINAL.has(job.status)) return; // cancelled before it started
  before = isWriter(job.tier) ? dirtySnapshot(job.root) : null;

  const prompt = fs.readFileSync(paths.prompt, "utf8");
  // Scoped read grant for the workspace. Measured on agy 1.5.30: --add-dir alone does not
  // cover reads by agy's own research subagents, and an unanswerable read prompt makes
  // headless agy drop the whole answer (exit 0, empty response).
  const extraAllow = [`read_file(${job.root})`];
  const addDirs = [job.root];
  if (job.materialFile) {
    // Oversized request or diff, kept in the job directory (never in the repository).
    extraAllow.push(`read_file(${job.materialFile})`);
    addDirs.push(path.dirname(job.materialFile));
  }

  const tier = tierFlags(job.tier, { extraAllow });
  const args = buildArgs({
    prompt,
    model: job.model?.model,
    effortFlag: job.model?.effortFlag,
    tierArgs: tier.args,
    conversationId: job.conversationId ?? undefined,
    addDirs,
    schemaPath: job.schema ?? undefined,
    printTimeout: job.printTimeout
  });
  job = updateJob(paths, { tierLabel: tier.label, agyArgs: describeArgs(args) });

  const logFd = fs.openSync(paths.log, "a");
  const raw = await runAgy(args, {
    cwd: job.cwd,
    stdoutFile: paths.stdout,
    logFd,
    onSpawn: (pid) => updateJob(paths, { agyPid: pid })
  });
  fs.closeSync(logFd);

  const stdout = fs.existsSync(paths.stdout) ? fs.readFileSync(paths.stdout, "utf8") : "";
  const logTail = fs.readFileSync(paths.log, "utf8").slice(-8000);
  const envelope = parseEnvelope(stdout);
  const run = classifyRun(raw, envelope, logTail);
  const result = {
    envelope,
    response: run.response || (envelope ? "" : stdout.trim()),
    deniedActions: run.denied,
    exitCode: raw.code,
    signal: raw.signal
  };
  let error = run.ok ? null : run.reason;
  if (run.ok && job.schema) {
    const parsed = parseReviewOutput(envelope, job.root);
    if (parsed.ok) result.review = parsed.review;
    else error = parsed.error;
  }
  if (!run.ok && run.errorText) error = `${error}: ${run.errorText}`;
  // agy's stderr is the only explanation for failures without a JSON envelope.
  if (error) result.stderrTail = logTail.trim().slice(-2000);
  if (before) result.workspaceChanges = diffSnapshots(before, dirtySnapshot(job.root));
  writeJsonAtomic(paths.result, result);

  updateJob(paths, (current) => ({
    ...current,
    status: current.cancelRequested ? "cancelled" : error ? "failed" : "completed",
    finishedAt: new Date().toISOString(),
    conversationId: envelope?.conversation_id ?? current.conversationId,
    error: current.cancelRequested ? current.error : error,
    hint: error ? hintFor(`${error}\n${result.stderrTail ?? ""}`) : null
  }));
}

// ---------------------------------------------------------------- main

const COMMANDS = {
  setup: cmdSetup,
  task: cmdTask,
  review: (argv) => cmdReview("review", argv),
  "adversarial-review": (argv) => cmdReview("adversarial-review", argv),
  status: cmdStatus,
  result: cmdResult,
  await: cmdAwait,
  cancel: cmdCancel,
  "task-resume-candidate": cmdResumeCandidate
};

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "_worker") {
    try {
      await worker(rest[0]);
    } catch (error) {
      try {
        updateJob(jobPaths(rest[0]), (current) => ({
          ...current,
          status: current.cancelRequested ? "cancelled" : "failed",
          finishedAt: new Date().toISOString(),
          error: current.error ?? `worker-error: ${error?.message ?? error}`
        }));
      } catch {}
      throw error;
    }
    return EXIT.ok;
  }
  const handler = COMMANDS[command];
  if (!handler) {
    err(`Usage: agy-companion.mjs <${Object.keys(COMMANDS).join("|")}> [options]`);
    return EXIT.usage;
  }
  return handler(rest);
}

main().then(
  (code) => process.exit(code ?? 0),
  (error) => {
    err(error instanceof UsageError ? error.message : `agy companion error: ${error?.stack ?? error}`);
    process.exit(error instanceof UsageError ? EXIT.usage : EXIT.failed);
  }
);
