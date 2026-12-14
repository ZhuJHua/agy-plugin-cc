// Permission tiers for headless agy runs.
//
// Every tier is expressed with documented agy controls only: `--mode`,
// per-run `--settings` (deny/allow rules), `--sandbox` and, for the explicit
// top tier, `--dangerously-skip-permissions`. Deny rules apply in every agy mode.
// The user's own permission rules are merged in, never replaced, so a
// per-run override cannot drop a deny rule the user configured.

import { UsageError } from "./errors.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const TIERS = ["read-only", "write", "auto", "full-access"];

// MCP tools are denied in the two restricted tiers: a configured MCP server could
// mutate external systems, and an MCP permission prompt that headless mode cannot
// answer would drop the whole response.
const READ_ONLY_DENY = ["write_file(*)", "command(*)", "execute_url(*)", "download_url(*)", "mcp(*)"];
const WRITE_DENY = ["command(*)", "execute_url(*)", "download_url(*)", "mcp(*)"];

export function userSettingsPath(env = process.env) {
  if (env.AGY_SETTINGS_PATH) return env.AGY_SETTINGS_PATH;
  return path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json");
}

export function readUserPermissions(env = process.env) {
  const file = userSettingsPath(env);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const perms = parsed?.permissions ?? {};
    const list = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
    return { allow: list(perms.allow), ask: list(perms.ask), deny: list(perms.deny), file, found: true };
  } catch (error) {
    if (error?.code === "ENOENT") return { allow: [], ask: [], deny: [], file, found: false };
    throw new UsageError(`Cannot read agy settings at ${file}: ${error.message}`);
  }
}

function union(...lists) {
  return [...new Set(lists.flat())];
}

/**
 * Build the agy flags for a tier.
 * @param {string} tier
 * @param {{extraAllow?: string[], env?: object}} [options]
 */
export function tierFlags(tier, options = {}) {
  if (!TIERS.includes(tier)) throw new UsageError(`Unknown permission tier ${tier}.`);
  const user = readUserPermissions(options.env);
  const extraAllow = options.extraAllow ?? [];
  const settings = (deny, extra = {}) => ({
    ...extra,
    permissions: { allow: union(user.allow, extraAllow), ask: user.ask, deny: union(user.deny, deny) }
  });

  switch (tier) {
    case "read-only":
      // Default mode (agentMode ""), not plan mode: measured on agy 1.5.30, plan mode
      // first writes its own plan artifact under ~/.gemini/antigravity-cli/brain, which
      // the write deny blocks, and then stops to ask for approval instead of working.
      // In default mode a denied tool returns an error to the model and the turn continues.
      return {
        args: ["--settings", JSON.stringify(settings(READ_ONLY_DENY, { agentMode: "" }))],
        label: "read-only (default mode; writes, commands and MCP tools denied)"
      };
    case "write":
      return { args: ["--mode", "accept-edits", "--settings", JSON.stringify(settings(WRITE_DENY))], label: "write (workspace edits; commands and MCP tools denied)" };
    case "auto":
      return { args: ["--mode", "auto", "--sandbox", "--settings", JSON.stringify(settings([]))], label: "auto (workspace edits, commands in agy's terminal sandbox)" };
    case "full-access":
      return { args: ["--mode", "auto", "--dangerously-skip-permissions", "--settings", JSON.stringify(settings([]))], label: "full-access (all tool permissions auto-approved; user deny rules still apply)" };
    default:
      throw new UsageError(`Unknown permission tier ${tier}.`);
  }
}

export function isWriter(tier) {
  return tier !== "read-only";
}
