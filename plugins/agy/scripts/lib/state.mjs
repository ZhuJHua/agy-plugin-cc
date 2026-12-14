// Job state on disk.
//
// Layout: <data>/workspaces/<hash>/jobs/<job-id>/{job.json,log.txt,agy-stdout.json,result.json,prompt.md}
// job.json is authoritative and is always replaced atomically (write tmp + rename).

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const TERMINAL = new Set(["completed", "failed", "cancelled"]);

// A fixed location, deliberately not CLAUDE_PLUGIN_DATA: Bash calls can inherit another
// plugin's value (observed: a codex plugin's data dir), and a root that moves between
// calls would make /agy:await unable to find jobs that /agy:rescue started.
export function dataRoot(env = process.env) {
  if (env.AGY_COMPANION_DATA) return env.AGY_COMPANION_DATA;
  return path.join(os.homedir(), ".claude", "agy-companion");
}

export function workspaceKey(root) {
  const real = fs.realpathSync.native(root);
  return `${path.basename(real).replace(/[^\w.-]/g, "_")}-${crypto.createHash("sha256").update(real).digest("hex").slice(0, 12)}`;
}

export function jobsDir(root, env) {
  return path.join(dataRoot(env), "workspaces", workspaceKey(root), "jobs");
}

export function newJobId(kind) {
  const prefix = kind === "task" ? "task" : "review";
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
}

export function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function jobPaths(dir) {
  return {
    dir,
    job: path.join(dir, "job.json"),
    log: path.join(dir, "log.txt"),
    stdout: path.join(dir, "agy-stdout.json"),
    result: path.join(dir, "result.json"),
    prompt: path.join(dir, "prompt.md")
  };
}

export function createJob(root, job, env) {
  const dir = path.join(jobsDir(root, env), job.id);
  // Jobs hold prompts and diffs: keep them private to the user.
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const paths = jobPaths(dir);
  writeJsonAtomic(paths.job, job);
  fs.writeFileSync(paths.log, "", { mode: 0o600 });
  return paths;
}

export function updateJob(paths, patch) {
  const current = readJson(paths.job);
  const next = typeof patch === "function" ? patch(current) : { ...current, ...patch };
  // Terminal states are final: a late write cannot resurrect or relabel a finished job.
  if (TERMINAL.has(current.status) && next.status !== current.status) return current;
  writeJsonAtomic(paths.job, next);
  return next;
}

export function listJobs(root, env) {
  const dir = jobsDir(root, env);
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const jobs = [];
  for (const name of names) {
    const paths = jobPaths(path.join(dir, name));
    try {
      jobs.push({ ...reconcile(paths), paths });
    } catch {
      // Ignore half-created directories.
    }
  }
  return jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function findJob(root, id, env) {
  const jobs = listJobs(root, env);
  if (!id) return jobs[0] ?? null;
  return jobs.find((job) => job.id === id) ?? jobs.find((job) => job.id.startsWith(id)) ?? null;
}

export function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Mark jobs whose worker died without recording an outcome. */
export function reconcile(paths) {
  const job = readJson(paths.job);
  if (TERMINAL.has(job.status)) return job;
  const age = Date.now() - Date.parse(job.createdAt);
  const lost = job.workerPid ? !pidAlive(job.workerPid) : age > 60_000;
  if (!lost) return job;
  return updateJob(paths, {
    status: job.cancelRequested ? "cancelled" : "failed",
    finishedAt: new Date().toISOString(),
    error: job.cancelRequested ? job.error : "worker-lost: the background worker exited without recording a result"
  });
}
