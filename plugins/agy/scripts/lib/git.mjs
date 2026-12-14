import { UsageError } from "./errors.mjs";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function git(cwd, args, { allowFail = false, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer });
  if (result.error) {
    if (allowFail) return null;
    throw result.error;
  }
  if (result.status !== 0) {
    if (allowFail) return null;
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || "").trim()}`);
  }
  return result.stdout;
}

export function repoRoot(cwd) {
  const out = git(cwd, ["rev-parse", "--show-toplevel"], { allowFail: true });
  return out ? out.trim() : null;
}

export function gitDir(cwd) {
  const out = git(cwd, ["rev-parse", "--absolute-git-dir"], { allowFail: true });
  return out ? out.trim() : null;
}

export function headRef(cwd) {
  return git(cwd, ["rev-parse", "HEAD"], { allowFail: true })?.trim() ?? null;
}

export function statusPorcelain(cwd) {
  const out = git(cwd, ["status", "--porcelain=v1", "-uall", "-z"], { allowFail: true });
  if (out === null) return null;
  const entries = {};
  const parts = out.split("\0");
  for (let index = 0; index < parts.length; index += 1) {
    const item = parts[index];
    if (!item) continue;
    const code = item.slice(0, 2);
    const file = item.slice(3);
    entries[file] = code;
    if (code[0] === "R" || code[0] === "C") index += 1; // skip rename source
  }
  return entries;
}

/** Fingerprint each dirty path so edits to already-dirty files are visible too. */
export function dirtySnapshot(cwd) {
  const status = statusPorcelain(cwd);
  if (status === null) return null;
  const files = Object.keys(status);
  const hashes = {};
  // `git hash-object --stdin-paths` aborts the whole batch on a deleted path or a
  // directory (submodule), so only regular files and symlinks are sent to it.
  const hashable = [];
  for (const file of files) {
    const stat = fs.lstatSync(path.join(cwd, file), { throwIfNoEntry: false });
    if (!stat) hashes[file] = "deleted";
    else if (stat.isDirectory()) hashes[file] = "directory";
    else hashable.push(file);
  }
  if (hashable.length > 0) {
    const out = spawnSync("git", ["hash-object", "--no-filters", "--stdin-paths"], {
      cwd,
      input: hashable.join("\n") + "\n",
      encoding: "utf8"
    });
    const lines = out.status === 0 ? out.stdout.trim().split("\n") : [];
    hashable.forEach((file, index) => {
      hashes[file] = lines[index] ?? `unhashed-${Date.now()}-${index}`;
    });
  }
  return { head: headRef(cwd), status, hashes };
}

export function diffSnapshots(before, after) {
  if (!before || !after) return null;
  const changed = [];
  const paths = new Set([...Object.keys(before.status), ...Object.keys(after.status)]);
  for (const file of [...paths].sort()) {
    const b = before.status[file];
    const a = after.status[file];
    if (b === undefined && a !== undefined) changed.push({ file, change: a.trim() || "changed" });
    else if (b !== undefined && a === undefined) changed.push({ file, change: "reverted-to-HEAD" });
    else if (before.hashes[file] !== after.hashes[file]) changed.push({ file, change: `${a.trim() || "changed"} (was already dirty)` });
  }
  return { headMoved: before.head !== after.head, changed };
}

export function defaultBase(cwd) {
  const remoteHead = git(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], { allowFail: true });
  if (remoteHead) return remoteHead.trim().replace(/^refs\/remotes\//, "");
  for (const candidate of ["main", "master", "origin/main", "origin/master"]) {
    if (git(cwd, ["rev-parse", "--verify", "--quiet", candidate], { allowFail: true })) return candidate;
  }
  return null;
}

/**
 * Collect a review target.
 * scope: auto | working-tree | branch
 */
export function collectReviewTarget(cwd, { scope = "auto", base, maxBytes = Infinity } = {}) {
  const root = repoRoot(cwd);
  if (!root) throw new UsageError("Reviews run inside a git repository; no repository found at " + cwd + ".");
  if (!["auto", "working-tree", "branch"].includes(scope)) {
    throw new UsageError(`Unsupported --scope ${scope}. Use auto, working-tree or branch.`);
  }
  if (base && scope === "working-tree") {
    throw new UsageError("--base reviews committed branch work and cannot be combined with --scope working-tree. Review them separately.");
  }
  let mode = scope;
  if (base) mode = "branch";
  const status = statusPorcelain(root) ?? {};
  const dirty = Object.keys(status);
  if (mode === "auto") mode = Object.keys(status).length > 0 ? "working-tree" : "branch";

  if (mode === "working-tree") {
    const hasHead = Boolean(headRef(root));
    const tracked = hasHead ? git(root, ["diff", "HEAD", "--no-color", "--no-ext-diff"]) : git(root, ["diff", "--cached", "--no-color"]);
    const untracked = Object.entries(status)
      .filter(([, code]) => code === "??")
      .map(([file]) => file);
    let untrackedDiff = "";
    for (const file of untracked) {
      // Stop early: truncateDiff cuts at its limit anyway, and a large untracked tree
      // (an unignored build directory) would otherwise stall the launch.
      if (Buffer.byteLength(tracked) + Buffer.byteLength(untrackedDiff) > maxBytes) break;
      const out = spawnSync("git", ["diff", "--no-index", "--no-color", "--", "/dev/null", file], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      untrackedDiff += out.stdout || "";
    }
    const diff = `${tracked}${untrackedDiff}`;
    return {
      root,
      mode,
      label: "working tree (uncommitted changes, including untracked files)",
      diff,
      files: Object.keys(status)
    };
  }

  const baseRef = base ?? defaultBase(root);
  if (!baseRef) throw new UsageError("No base branch found. Pass --base <ref>.");
  const mergeBase = git(root, ["merge-base", baseRef, "HEAD"], { allowFail: true })?.trim();
  if (!mergeBase) throw new UsageError(`Cannot find a merge base between ${baseRef} and HEAD.`);
  const diff = git(root, ["diff", "--no-color", "--no-ext-diff", `${mergeBase}...HEAD`]);
  const files = git(root, ["diff", "--name-only", `${mergeBase}...HEAD`]).split("\n").filter(Boolean);
  const log = git(root, ["log", "--oneline", "--no-decorate", `${mergeBase}..HEAD`], { allowFail: true }) ?? "";
  // --write runs never commit, so their edits live only in the working tree.
  const note = dirty.length
    ? `The working tree also has ${dirty.length} uncommitted change(s) that are NOT part of this diff, so files on disk may differ from it: ${dirty.slice(0, 20).join(", ")}${dirty.length > 20 ? ", …" : ""}. Review those separately with --scope working-tree.`
    : null;
  return { root, mode: "branch", label: `branch HEAD against ${baseRef} (merge base ${mergeBase.slice(0, 12)})`, diff, files, log, base: baseRef, note };
}
