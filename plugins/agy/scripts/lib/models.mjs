// Model and effort resolution.
//
// agy exposes Gemini models as slugs that carry the thinking level, e.g.
// `gemini-4-neon-high`. This module maps family aliases plus `--effort` onto a
// slug, and validates it against `agy models` when that list is available.

import { UsageError } from "./errors.mjs";
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const FAMILIES = ["carbon", "neon", "hydrogen"];

// Used only when a family alias is given without --effort. Mirrors the Gemini API
// defaults: Neon and Hydrogen default to high; Carbon tops out at high and
// defaults to medium.
export const DEFAULT_FAMILY_EFFORT = { carbon: "medium", neon: "high", hydrogen: "high" };

const SLUG_WITH_EFFORT = /^(.+)-(low|medium|high|xhigh|max)$/;

export function normalizeEffort(effort) {
  if (effort === undefined || effort === null || effort === "") return undefined;
  const value = String(effort).toLowerCase();
  if (!EFFORTS.includes(value)) {
    throw new UsageError(`Unsupported --effort ${effort}. Use one of: ${EFFORTS.join(", ")}.`);
  }
  return value;
}

/**
 * Resolve user controls into the agy flags to send.
 * @returns {{model?: string, effortFlag?: string, effort?: string, family?: string, source: string}}
 */
export function resolveModel({ model, effort }) {
  const level = normalizeEffort(effort);
  if (!model) {
    // No model: let agy pick its configured default, but forward the effort flag.
    return { effortFlag: level, effort: level, source: level ? "effort-only" : "agy-default" };
  }
  const raw = String(model).trim().toLowerCase();
  const family = raw.replace(/^gemini-4-/, "");
  if (FAMILIES.includes(family)) {
    const chosen = level ?? DEFAULT_FAMILY_EFFORT[family];
    return { model: `gemini-4-${family}-${chosen}`, effort: chosen, family, source: "alias" };
  }
  const match = SLUG_WITH_EFFORT.exec(raw);
  if (match) {
    const chosen = level ?? match[2];
    const fam = /^gemini-4-([a-z]+)$/.exec(match[1])?.[1];
    return { model: `${match[1]}-${chosen}`, effort: chosen, family: fam, source: "slug" };
  }
  // Unknown shape: pass through and let agy validate; send effort separately.
  return { model: String(model).trim(), effortFlag: level, effort: level, source: "passthrough" };
}

/** Parse `agy models` text output into a list of slugs. */
export function parseModelList(text) {
  const slugs = new Set();
  for (const match of String(text).matchAll(/(?<![\w.-])((?:gemini|claude|gpt)-[a-z0-9.]+(?:-[a-z0-9.]+)*)(?![\w.-])/gi)) {
    slugs.add(match[1].toLowerCase());
  }
  return [...slugs];
}

/** Returns an error message when `slug` is not offered, or null when fine/unknown. */
export function checkModelAvailable(slug, available) {
  if (!slug || !available || available.length === 0) return null;
  if (available.includes(slug)) return null;
  const match = SLUG_WITH_EFFORT.exec(slug);
  const prefix = match ? match[1] : slug;
  const siblings = available.filter((item) => item.startsWith(`${prefix}-`));
  if (siblings.length > 0) {
    return `Model ${slug} is not offered by this agy account. Levels available for ${prefix}: ${siblings
      .map((item) => item.slice(prefix.length + 1))
      .join(", ")}.`;
  }
  const gemini = available.filter((item) => item.startsWith("gemini-"));
  return `Model ${slug} is not offered by this agy account. Available Gemini models: ${gemini.join(", ") || "none listed"}.`;
}
