// Thin wrapper around the unmodified `agy` binary in headless print mode.
//
// The plugin never reads, copies or forwards Antigravity credentials: it only
// spawns `agy -p` and reads its documented JSON envelope. Prompts travel as a
// single argv element (no shell), so quoting and backslashes arrive intact.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";

export function agyBin(env = process.env) {
  return env.AGY_BIN || "agy";
}

export function runSync(args, { env = process.env, timeoutMs = 30_000, cwd } = {}) {
  const result = spawnSync(agyBin(env), args, { env, cwd, encoding: "utf8", timeout: timeoutMs });
  return {
    ok: !result.error && result.status === 0,
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ? (result.error.code === "ENOENT" ? "agy-not-found" : result.error.message) : null
  };
}

// Linux caps one argv element at 128 KiB; stay well below it.
export const MAX_INLINE_PROMPT_BYTES = 96 * 1024;

/**
 * @param {{prompt: string, model?: string, effortFlag?: string, tierArgs: string[], conversationId?: string,
 *          addDirs?: string[], schemaPath?: string, printTimeout?: string}} spec
 */
export function buildArgs(spec) {
  // `-p` must be immediately followed by the prompt, or the next flag is read as the prompt.
  const args = ["-p", spec.prompt, "--output-format", "json"];
  if (spec.model) args.push("--model", spec.model);
  if (spec.effortFlag) args.push("--effort", spec.effortFlag);
  if (spec.conversationId) args.push("--conversation", spec.conversationId);
  for (const dir of spec.addDirs ?? []) args.push("--add-dir", dir);
  if (spec.schemaPath) args.push("--json-schema", spec.schemaPath);
  if (spec.printTimeout) args.push("--print-timeout", spec.printTimeout);
  args.push(...spec.tierArgs);
  return args;
}

/** Redact the prompt for logs and job metadata. */
export function describeArgs(args) {
  return args.map((value, index) => (index === 1 && args[0] === "-p" ? `<prompt ${Buffer.byteLength(value)} bytes>` : value));
}

/**
 * Spawn agy and resolve with its raw outcome. The child stays in the caller's
 * process group so cancelling the worker's group stops agy too.
 */
export function runAgy(args, { cwd, env = process.env, stdoutFile, logFd, onSpawn }) {
  return new Promise((resolve) => {
    const out = fs.openSync(stdoutFile, "w", 0o600);
    let child;
    try {
      child = spawn(agyBin(env), args, { cwd, env, stdio: ["ignore", out, logFd ?? "ignore"] });
    } catch (error) {
      fs.closeSync(out);
      resolve({ code: null, signal: null, spawnError: error.message });
      return;
    }
    onSpawn?.(child.pid);
    child.on("error", (error) => {
      fs.closeSync(out);
      resolve({ code: null, signal: null, spawnError: error.code === "ENOENT" ? "agy-not-found" : error.message });
    });
    child.on("close", (code, signal) => {
      try {
        fs.closeSync(out);
      } catch {}
      resolve({ code, signal, spawnError: null });
    });
  });
}

/** Parse agy's `--output-format json` envelope (one JSON object, possibly after noise). */
export function parseEnvelope(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {}
  // Fall back to the last line that parses as an object.
  const lines = trimmed.split("\n").reverse();
  for (const line of lines) {
    const candidate = line.trim();
    if (!candidate.startsWith("{")) continue;
    try {
      return JSON.parse(candidate);
    } catch {}
  }
  return null;
}

/**
 * Classify a finished run.
 * @returns {{ok: boolean, reason?: string, envelope: object|null, response: string, denied: object[]}}
 */
export function classifyRun(raw, envelope, stderrTail = "") {
  const errorText = envelope?.error === undefined || envelope?.error === null ? "" : typeof envelope.error === "string" ? envelope.error : JSON.stringify(envelope.error);
  const result = classify(raw, envelope, stderrTail, errorText);
  return { ...result, errorText };
}

function classify(raw, envelope, stderrTail, errorText) {
  const denied = Array.isArray(envelope?.denied_actions) ? envelope.denied_actions : [];
  const response = typeof envelope?.response === "string" ? envelope.response : "";
  if (raw.spawnError === "agy-not-found") return { ok: false, reason: "agy-not-found", envelope, response, denied };
  if (raw.spawnError) return { ok: false, reason: `spawn-failed: ${raw.spawnError}`, envelope, response, denied };
  if (raw.code === 3 || envelope?.finished_reason === "print_timeout" || /DEADLINE_EXCEEDED/.test(stderrTail)) {
    return { ok: false, reason: "agy-print-timeout", envelope, response, denied };
  }
  if (/authentication required/i.test(stderrTail) || /authentication required/i.test(errorText)) {
    return { ok: false, reason: "authentication-required", envelope, response, denied };
  }
  if (!envelope) {
    return { ok: false, reason: raw.code === 0 ? "no-json-envelope" : `agy-exit-${raw.code ?? raw.signal}`, envelope, response, denied };
  }
  if (envelope.status !== "SUCCESS") {
    return { ok: false, reason: `agy-status-${String(envelope.status).toLowerCase()}`, envelope, response, denied };
  }
  const structured = envelope.structured_output;
  if (!response.trim() && (structured === undefined || structured === null)) {
    // agy exits 0 with SUCCESS when a headless permission was soft-denied and the turn was dropped.
    return { ok: false, reason: denied.length ? "empty-response-after-denied-action" : "empty-response", envelope, response, denied };
  }
  return { ok: true, envelope, response, denied };
}
