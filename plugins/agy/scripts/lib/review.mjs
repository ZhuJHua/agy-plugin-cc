// Review payload construction and output validation.

const SEVERITIES = ["critical", "high", "medium", "low"];
const VERDICTS = ["approve", "needs-attention", "inconclusive"];

export const MAX_DIFF_BYTES = 400 * 1024;

export const REVIEW_INSTRUCTIONS = {
  review:
    "Review this change for correctness and regressions. Check it against its evident intent, its callers and the tests that cover it.",
  "adversarial-review":
    "Review this change adversarially. Challenge the implementation and its design assumptions, not just the code details: hidden assumptions, failure handling, partial failure, retries, rollback, races, compatibility, and whether a simpler or safer approach was available. A safer alternative alone is not a defect: mention it in the summary or next_steps, keep it out of findings, and do not withhold approve for it. Investigate the user's focus without inventing problems to satisfy the framing."
};

export function truncateDiff(diff, limit = MAX_DIFF_BYTES) {
  const bytes = Buffer.byteLength(diff);
  if (bytes <= limit) return { diff, truncated: false, bytes };
  const cut = Buffer.from(diff).subarray(0, limit).toString("utf8");
  const lastFile = cut.lastIndexOf("\ndiff --git ");
  const kept = lastFile > 0 ? cut.slice(0, lastFile) : cut;
  return {
    diff: `${kept}\n\n[diff truncated: ${bytes} bytes total, ${Buffer.byteLength(kept)} shown. Open the remaining changed files directly.]\n`,
    truncated: true,
    bytes
  };
}

function stripFences(text) {
  const match = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  return match ? match[1] : text;
}

function extractJson(text) {
  const body = stripFences(String(text ?? "")).trim();
  try {
    return JSON.parse(body);
  } catch {}
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(body.slice(start, end + 1));
    } catch {}
  }
  return undefined;
}

/** Reduce a markdown link, file:// URI or absolute path to a repository-relative path. */
export function normalizeFile(file, root) {
  let value = String(file).trim();
  const link = /^\[[^\]]*\]\(([^)]+)\)$/.exec(value);
  if (link) value = link[1];
  value = value.replace(/^file:\/\//, "").replace(/#L\d+(-L?\d+)?$/, "");
  try {
    value = decodeURIComponent(value);
  } catch {}
  if (root) {
    for (const prefix of [root, root.replace(/^\/private\//, "/")]) {
      if (value.startsWith(prefix + "/")) return value.slice(prefix.length + 1);
    }
  }
  return value;
}

/** @returns {{ok: true, review: object} | {ok: false, error: string}} */
export function parseReviewOutput(envelope, root) {
  let candidate = envelope?.structured_output;
  if (typeof candidate === "string") candidate = extractJson(candidate);
  if (candidate === undefined || candidate === null) candidate = extractJson(envelope?.response);
  if (!candidate || typeof candidate !== "object") return { ok: false, error: "invalid-output: no JSON review object found" };
  const errors = [];
  if (!VERDICTS.includes(candidate.verdict)) errors.push(`verdict must be one of ${VERDICTS.join(", ")}`);
  if (typeof candidate.summary !== "string" || !candidate.summary.trim()) errors.push("summary is required");
  if (!Array.isArray(candidate.findings)) errors.push("findings must be an array");
  if (candidate.next_steps !== undefined && !Array.isArray(candidate.next_steps)) errors.push("next_steps must be an array");
  const findings = Array.isArray(candidate.findings) ? candidate.findings : [];
  findings.forEach((finding, index) => {
    if (!finding || typeof finding !== "object") return errors.push(`finding ${index + 1} is not an object`);
    if (!SEVERITIES.includes(finding.severity)) errors.push(`finding ${index + 1} has invalid severity`);
    for (const key of ["title", "body", "file"]) {
      if (typeof finding[key] !== "string" || !finding[key].trim()) errors.push(`finding ${index + 1} is missing ${key}`);
    }
  });
  // Cross-field rules live here rather than in the JSON schema: Google's structured
  // output guidance warns that unions combined with array-length bounds inflate the
  // decoding grammar. `inconclusive` may carry partial concerns.
  if (candidate.verdict === "approve" && findings.length > 0) errors.push("approve verdict must have no findings");
  if (candidate.verdict === "needs-attention" && findings.length === 0) errors.push("needs-attention verdict needs at least one finding");
  if (errors.length) return { ok: false, error: `invalid-output: ${errors.join("; ")}` };
  const order = (finding) => SEVERITIES.indexOf(finding.severity);
  const normalized = findings.map((finding) => ({ ...finding, file: normalizeFile(finding.file, root) }));
  return {
    ok: true,
    review: { ...candidate, findings: normalized.sort((a, b) => order(a) - order(b)), next_steps: candidate.next_steps ?? [] }
  };
}
