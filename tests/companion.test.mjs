import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseArgs } from "../plugins/agy/scripts/lib/args.mjs";
import { checkModelAvailable, parseModelList, resolveModel } from "../plugins/agy/scripts/lib/models.mjs";
import { tierFlags } from "../plugins/agy/scripts/lib/permissions.mjs";
import { dirtySnapshot } from "../plugins/agy/scripts/lib/git.mjs";
import { normalizeFile, parseReviewOutput } from "../plugins/agy/scripts/lib/review.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COMPANION = path.join(HERE, "..", "plugins", "agy", "scripts", "agy-companion.mjs");
const FAKE = path.join(HERE, "fake-agy.mjs");
fs.chmodSync(FAKE, 0o755);

function sandbox({ git = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agy-plugin-test-"));
  const repo = path.join(base, "repo");
  fs.mkdirSync(repo);
  if (git) {
    const run = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    run("init", "-q");
    fs.writeFileSync(path.join(repo, "a.txt"), "1\n");
    run("add", ".");
    run("-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "init");
  }
  const env = {
    ...process.env,
    AGY_BIN: FAKE,
    AGY_COMPANION_DATA: path.join(base, "data"),
    AGY_SETTINGS_PATH: path.join(base, "settings.json"),
    FAKE_AGY_ARGS_FILE: path.join(base, "args.jsonl")
  };
  delete env.CLAUDE_PLUGIN_DATA;
  return { base, repo, env };
}

function companion(box, args, extraEnv = {}) {
  return spawnSync(process.execPath, [COMPANION, ...args], {
    cwd: box.repo,
    env: { ...box.env, ...extraEnv },
    encoding: "utf8",
    timeout: 60_000
  });
}

function agyCalls(box) {
  if (!fs.existsSync(box.env.FAKE_AGY_ARGS_FILE)) return [];
  return fs
    .readFileSync(box.env.FAKE_AGY_ARGS_FILE, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((argv) => argv[0] === "-p");
}

const flagValue = (argv, name) => argv[argv.indexOf(name) + 1];

// ------------------------------------------------------------------ units

test("raw args keep request text verbatim after the control prefix", () => {
  const raw = `--write --model 'neon' fix "quoted" it's a \\ back\\slash --not-a-flag`;
  const { options, text } = parseArgs(["--raw-args", raw], { values: ["model"], booleans: ["write"] });
  assert.equal(options.write, true);
  assert.equal(options.model, "neon");
  assert.equal(text, `fix "quoted" it's a \\ back\\slash --not-a-flag`);
});

test("unknown leading option is rejected", () => {
  assert.throws(() => parseArgs(["--nope"], { values: [], booleans: [] }), /Unknown option/);
});

test("model aliases resolve to effort-suffixed slugs", () => {
  assert.equal(resolveModel({ model: "neon" }).model, "gemini-4-neon-high");
  assert.equal(resolveModel({ model: "carbon" }).model, "gemini-4-carbon-medium");
  assert.equal(resolveModel({ model: "hydrogen", effort: "low" }).model, "gemini-4-hydrogen-low");
  assert.equal(resolveModel({ model: "gemini-4-neon-high", effort: "xhigh" }).model, "gemini-4-neon-xhigh");
  assert.deepEqual(resolveModel({ effort: "medium" }), { effortFlag: "medium", effort: "medium", source: "effort-only" });
  assert.equal(resolveModel({ model: "gemini-pro-orchestrator-neon", effort: "high" }).effortFlag, "high");
  assert.throws(() => resolveModel({ model: "neon", effort: "huge" }), /Unsupported --effort/);
});

test("model availability names the levels on offer", () => {
  const models = parseModelList("gemini-4-carbon-high  Carbon\ngemini-4-carbon-low Carbon\ngemini-4-neon-xhigh Neon");
  assert.deepEqual(models, ["gemini-4-carbon-high", "gemini-4-carbon-low", "gemini-4-neon-xhigh"]);
  assert.match(checkModelAvailable("gemini-4-carbon-xhigh", models), /high, low/);
  assert.equal(checkModelAvailable("gemini-4-neon-xhigh", models), null);
  assert.equal(checkModelAvailable("anything", null), null);
});

test("tiers merge the user's deny rules instead of replacing them", () => {
  const box = sandbox({ git: false });
  fs.writeFileSync(box.env.AGY_SETTINGS_PATH, JSON.stringify({ permissions: { deny: ["read_file(~/.ssh)"], allow: ["command(git)"] } }));
  const readOnly = tierFlags("read-only", { env: box.env });
  assert.ok(!readOnly.args.includes("--mode"), "read-only avoids plan mode");
  const settings = JSON.parse(flagValue(readOnly.args, "--settings"));
  assert.equal(settings.agentMode, "");
  assert.ok(settings.permissions.deny.includes("read_file(~/.ssh)"));
  assert.ok(settings.permissions.deny.includes("write_file(*)"));
  assert.ok(settings.permissions.deny.includes("command(*)"));
  const full = tierFlags("full-access", { env: box.env });
  assert.ok(full.args.includes("--dangerously-skip-permissions"));
  assert.ok(JSON.parse(flagValue(full.args, "--settings")).permissions.deny.includes("read_file(~/.ssh)"));
  assert.ok(!tierFlags("write", { env: box.env }).args.includes("--dangerously-skip-permissions"));
});

test("review output validation enforces verdict consistency", () => {
  assert.equal(parseReviewOutput({ structured_output: { verdict: "approve", summary: "ok", findings: [] } }).ok, true);
  const bad = parseReviewOutput({
    structured_output: { verdict: "approve", summary: "ok", findings: [{ severity: "high", title: "t", body: "b", file: "f" }] }
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /approve verdict/);
  assert.equal(parseReviewOutput({ response: "no json here" }).ok, false);
  const partial = parseReviewOutput({
    structured_output: { verdict: "inconclusive", summary: "could not open x", findings: [{ severity: "low", title: "t", body: "b", file: "f", line_start: null }] }
  });
  assert.equal(partial.ok, true, "inconclusive may carry partial concerns");
});

test("finding paths are normalized to repository-relative form", () => {
  assert.equal(normalizeFile("[a.js](file:///r/src/a.js#L3)", "/r"), "src/a.js");
  assert.equal(normalizeFile("/private/tmp/r/b.js", "/private/tmp/r"), "b.js");
  assert.equal(normalizeFile("/tmp/r/b.js", "/private/tmp/r"), "b.js");
  assert.equal(normalizeFile("c/d.js", "/r"), "c/d.js");
});

test("an apostrophe in the first request word is plain text", () => {
  const { options, text } = parseArgs(["--raw-args", "--write Don't touch the parser"], { values: [], booleans: ["write"] });
  assert.equal(options.write, true);
  assert.equal(text, "Don't touch the parser");
  const quoted = parseArgs(["--raw-args", "--model 'neon' it's fine"], { values: ["model"], booleans: [] });
  assert.equal(quoted.options.model, "neon");
  assert.equal(quoted.text, "it's fine");
});

test("restricted tiers deny MCP tools", () => {
  for (const tier of ["read-only", "write"]) {
    const settings = JSON.parse(tierFlags(tier, { env: { AGY_SETTINGS_PATH: "/nonexistent" } }).args.at(-1));
    assert.ok(settings.permissions.deny.includes("mcp(*)"), tier);
  }
});

test("dirty snapshot survives deleted files and still sees other edits", () => {
  const box = sandbox();
  fs.writeFileSync(path.join(box.repo, "b.txt"), "b\n");
  spawnSync("git", ["add", "."], { cwd: box.repo });
  spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "b"], { cwd: box.repo });
  fs.rmSync(path.join(box.repo, "b.txt"));
  fs.writeFileSync(path.join(box.repo, "a.txt"), "changed\n");
  const snap = dirtySnapshot(box.repo);
  assert.equal(snap.hashes["b.txt"], "deleted");
  assert.match(snap.hashes["a.txt"], /^[0-9a-f]{40}$/);
});

// ------------------------------------------------------------------ end to end

test("task sends the prompt as one argv element with model, tier and json output", () => {
  const box = sandbox();
  const request = `explain "this" it's \\ fine $(not run)`;
  const run = companion(box, ["task", "--raw-args", `--model neon --effort xhigh ${request}`], { FAKE_AGY_MODE: "echo-prompt" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /— completed/);
  assert.ok(run.stdout.includes(request), "request reaches agy verbatim");
  const [argv] = agyCalls(box);
  assert.equal(argv[0], "-p");
  assert.equal(flagValue(argv, "--model"), "gemini-4-neon-xhigh");
  assert.equal(flagValue(argv, "--output-format"), "json");
  assert.ok(!argv.includes("--mode"));
  assert.equal(JSON.parse(flagValue(argv, "--settings")).agentMode, "");
  assert.equal(flagValue(argv, "--add-dir"), fs.realpathSync(box.repo));
  assert.ok(!argv.includes("--dangerously-skip-permissions"));
  const allow = JSON.parse(flagValue(argv, "--settings")).permissions.allow;
  assert.ok(allow.includes(`read_file(${fs.realpathSync(box.repo)})`), "workspace read grant");
});

test("unavailable model level fails before launching agy", () => {
  const box = sandbox();
  const run = companion(box, ["task", "--model", "carbon", "--effort", "xhigh", "--", "hi"]);
  assert.equal(run.status, 64);
  assert.match(run.stderr, /Levels available for gemini-4-carbon: high, medium, low/);
  assert.equal(agyCalls(box).length, 0);
});

test("write tier requires git and reports workspace changes", () => {
  const plain = sandbox({ git: false });
  const refused = companion(plain, ["task", "--write", "--", "make a file"]);
  assert.equal(refused.status, 64);
  assert.match(refused.stderr, /git repository/);

  const box = sandbox();
  const run = companion(box, ["task", "--write", "--", "make a file"], { FAKE_AGY_MODE: "write" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /agy-made\.txt — \?\?/);
  const [argv] = agyCalls(box);
  assert.equal(flagValue(argv, "--mode"), "accept-edits");
  assert.ok(JSON.parse(flagValue(argv, "--settings")).permissions.deny.includes("command(*)"));
});

test("empty answer after a soft-denied permission is a failure, not success", () => {
  const box = sandbox();
  const run = companion(box, ["task", "--", "look around"], { FAKE_AGY_MODE: "denied" });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /empty-response-after-denied-action/);
  assert.match(run.stdout, /ReadFile \(read_file\)/);
});

test("agy print timeout is reported as failed with a hint", () => {
  const box = sandbox();
  const run = companion(box, ["task", "--job-timeout", "5m", "--", "slow"], { FAKE_AGY_MODE: "timeout" });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /agy-print-timeout/);
  assert.equal(flagValue(agyCalls(box)[0], "--print-timeout"), "5m");
});

test("review sends the diff with a JSON schema and renders sorted findings", () => {
  const box = sandbox();
  fs.writeFileSync(path.join(box.repo, "a.txt"), "2\n");
  fs.writeFileSync(path.join(box.repo, "new.txt"), "new\n");
  const run = companion(box, ["review", "--model", "neon", "focus", "on", "values"], { FAKE_AGY_MODE: "review-findings" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /needs-attention/);
  assert.ok(run.stdout.indexOf("[high]") < run.stdout.indexOf("[low]"));
  const [argv] = agyCalls(box);
  assert.ok(flagValue(argv, "--json-schema").endsWith("review-output.schema.json"));
  assert.match(argv[1], /\+2/);
  assert.match(argv[1], /new\.txt/);
  assert.match(argv[1], /User focus[^\n]*\nfocus on values/);
  // Material first, instructions last.
  assert.ok(argv[1].indexOf("+2") < argv[1].indexOf("## Verdict"));
  assert.ok(argv[1].indexOf("+2") < argv[1].indexOf("focus on values"));
});

test("review accepts --prompt-file focus and rejects --base with --scope working-tree", () => {
  const box = sandbox();
  fs.writeFileSync(path.join(box.repo, "a.txt"), "2\n");
  const focus = path.join(box.base, "focus.md");
  fs.writeFileSync(focus, "check the rounding");
  const run = companion(box, ["review", "--prompt-file", focus], { FAKE_AGY_MODE: "review-approve" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(agyCalls(box)[0][1], /check the rounding/);
  const both = companion(box, ["review", "--base", "HEAD", "--scope", "working-tree"]);
  assert.equal(both.status, 64);
  assert.match(both.stderr, /cannot be combined/);
});

test("branch review warns about uncommitted changes outside the diff", () => {
  const box = sandbox();
  const git = (...args) => spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd: box.repo, encoding: "utf8" });
  git("checkout", "-qb", "feature");
  fs.writeFileSync(path.join(box.repo, "c.txt"), "c\n");
  git("add", ".");
  git("commit", "-qm", "c");
  fs.writeFileSync(path.join(box.repo, "a.txt"), "dirty\n");
  const base = git("rev-parse", "HEAD~1").stdout.trim();
  const run = companion(box, ["review", "--base", base], { FAKE_AGY_MODE: "review-approve" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(agyCalls(box)[0][1], /NOT part of this diff[^\n]*a\.txt/);
});

test("a conversation in use by a running job cannot be resumed", () => {
  const box = sandbox();
  const first = companion(box, ["task", "--background", "--thread", "conv-1", "--", "a"], { FAKE_AGY_DELAY_MS: "3000" });
  assert.equal(first.status, 0, first.stderr);
  const second = companion(box, ["task", "--thread", "conv-1", "--", "b"]);
  assert.equal(second.status, 64);
  assert.match(second.stderr, /still in use/);
  companion(box, ["await", "--timeout-ms", "20000"]);
});

test("multiple tier flags are rejected", () => {
  const box = sandbox();
  const run = companion(box, ["task", "--write", "--auto", "--", "x"]);
  assert.equal(run.status, 64);
  assert.match(run.stderr, /Choose only one/);
});

test("invalid review output fails the job and keeps the raw answer", () => {
  const box = sandbox();
  fs.writeFileSync(path.join(box.repo, "a.txt"), "2\n");
  const run = companion(box, ["adversarial-review"], { FAKE_AGY_MODE: "review-invalid" });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /invalid-output/);
  assert.match(run.stdout, /I think it is fine/);
});

test("clean tree has nothing to review", () => {
  const box = sandbox();
  const run = companion(box, ["review", "--scope", "working-tree"]);
  assert.equal(run.status, 64);
  assert.match(run.stderr, /Nothing to review/);
});

test("background launch, await timeout 124, then completion and resume", () => {
  const box = sandbox();
  const env = { FAKE_AGY_DELAY_MS: "2500" };
  const launch = companion(box, ["task", "--background", "--", "slow one"], env);
  assert.equal(launch.status, 0, launch.stderr);
  const id = /task-[a-z0-9]+-[a-f0-9]+/.exec(launch.stdout)[0];

  const early = companion(box, ["await", id, "--timeout-ms", "300"]);
  assert.equal(early.status, 124);
  assert.match(early.stdout, /still running/);

  const status = companion(box, ["status"]);
  assert.match(status.stdout, new RegExp(id));

  const done = companion(box, ["await", id]);
  assert.equal(done.status, 0, done.stderr);
  const cid = /Conversation: (conv-\w+)/.exec(done.stdout)[1];

  const result = companion(box, ["result", "--json"]);
  assert.equal(JSON.parse(result.stdout).job.conversationId, cid);

  const candidate = JSON.parse(companion(box, ["task-resume-candidate", "--json"]).stdout);
  assert.equal(candidate.conversationId, cid);

  const resumed = companion(box, ["task", "--resume", "--", "and then?"], { FAKE_AGY_MODE: "echo-prompt" });
  assert.equal(resumed.status, 0, resumed.stderr);
  const last = agyCalls(box).at(-1);
  assert.equal(flagValue(last, "--conversation"), cid);
  assert.match(last[1], /^Follow-up from Claude Code/);
});

test("a second writer is refused while one is active, and cancel stops it", () => {
  const box = sandbox();
  const env = { FAKE_AGY_DELAY_MS: "20000" };
  const first = companion(box, ["task", "--write", "--background", "--", "long edit"], env);
  assert.equal(first.status, 0, first.stderr);
  const id = /task-[a-z0-9]+-[a-f0-9]+/.exec(first.stdout)[0];

  const second = companion(box, ["task", "--write", "--", "other edit"], env);
  assert.equal(second.status, 64);
  assert.match(second.stderr, new RegExp(id));

  const reader = companion(box, ["task", "--background", "--", "read only is fine"], env);
  assert.equal(reader.status, 0, reader.stderr);

  const cancel = companion(box, ["cancel", id]);
  assert.equal(cancel.status, 0, cancel.stderr);
  assert.match(cancel.stdout, /cancelled/);
  const status = JSON.parse(companion(box, ["status", id, "--json"]).stdout);
  assert.equal(status.job.status, "cancelled");

  const readerId = /task-[a-z0-9]+-[a-f0-9]+/.exec(reader.stdout)[0];
  companion(box, ["cancel", readerId]);
});

test("oversized prompts are handed over as a readable file", () => {
  const box = sandbox();
  const big = "x".repeat(120 * 1024);
  const file = path.join(box.base, "big.txt");
  fs.writeFileSync(file, big);
  const run = companion(box, ["task", "--prompt-file", file, "--", "summarise"]);
  assert.equal(run.status, 0, run.stderr);
  const [argv] = agyCalls(box);
  // Instructions stay inline; only the material moves, with its size and the read limit.
  assert.match(argv[1], /## Report format/);
  assert.match(argv[1], /too large to inline[\s\S]*46,080 bytes/);
  assert.ok(Buffer.byteLength(argv[1]) < 96 * 1024);
  const settings = JSON.parse(flagValue(argv, "--settings"));
  const allow = settings.permissions.allow.find((rule) => rule.endsWith("material.txt)"));
  const payload = allow.slice("read_file(".length, -1);
  assert.ok(fs.readFileSync(payload, "utf8").includes(big));
  assert.ok(!payload.startsWith(box.repo), "material stays out of the repository");
  assert.equal(fs.statSync(payload).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(payload)).mode & 0o777, 0o700);
});

test("setup reports models per family", () => {
  const box = sandbox();
  const run = companion(box, ["setup", "--json"]);
  const report = JSON.parse(run.stdout);
  assert.equal(report.ready, true);
  assert.deepEqual(report.models.carbon, ["high", "medium", "low"]);
  const unauth = JSON.parse(companion(box, ["setup", "--json"], { FAKE_AGY_MODE: "unauthenticated" }).stdout);
  assert.equal(unauth.ready, false);
});
