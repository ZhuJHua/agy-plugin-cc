// Argument parsing for the agy companion.

import { UsageError } from "./errors.mjs";
//
// Two transports:
// - Structured argv: `task --write --model neon -- "literal request"`.
// - `--raw-args "<string>"`: the slash-command transport. Only the leading control
//   prefix is decoded; the first token that is not a flag (or anything after `--`)
//   starts the request, which is kept byte-for-byte, quotes and backslashes included.

export function tokenizeShellWord(raw, start) {
  let index = start;
  let value = "";
  let quote = null;
  for (; index < raw.length; index += 1) {
    const c = raw[index];
    if (c === "\\" && quote !== "'" && /[\\\s'"]/.test(raw[index + 1] ?? "")) {
      value += raw[index + 1];
      index += 1;
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
      else value += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (/\s/.test(c)) break;
    value += c;
  }
  if (quote) throw new UsageError("Unclosed quote in --raw-args.");
  return { value, end: index };
}

export function expandRawArgs(raw, spec) {
  const out = [];
  let index = 0;
  let expectingValue = false;
  while (index < raw.length) {
    while (index < raw.length && /\s/.test(raw[index])) index += 1;
    if (index >= raw.length) break;
    if (!expectingValue && raw[index] !== "-") {
      // Request text begins here: keep the remainder verbatim. Checked before
      // tokenizing so an apostrophe in the first word ("Don't …") is just text.
      out.push("--", raw.slice(index).trimEnd());
      return out;
    }
    const { value, end } = tokenizeShellWord(raw, index);
    if (expectingValue) {
      out.push(value);
      expectingValue = false;
      index = end;
      continue;
    }
    if (value === "--") {
      let rest = end;
      while (rest < raw.length && /\s/.test(raw[rest])) rest += 1;
      out.push("--");
      if (rest < raw.length) out.push(raw.slice(rest).trimEnd());
      return out;
    }
    out.push(value);
    const key = normalizeKey(value, spec);
    expectingValue = !value.includes("=") && spec.values.has(key);
    index = end;
  }
  return out;
}

function normalizeKey(token, spec) {
  const bare = token.replace(/^--?/, "").split("=")[0];
  return spec.aliases?.[bare] ?? bare;
}

/**
 * @param {string[]} argv
 * @param {{values?: string[], booleans?: string[], aliases?: Record<string,string>, interleaved?: boolean}} config
 */
export function parseArgs(argv, config = {}) {
  const spec = {
    values: new Set(config.values ?? []),
    booleans: new Set(config.booleans ?? []),
    aliases: config.aliases ?? {}
  };
  const options = {};
  const positionals = [];
  let tokens = [...argv];
  let rawSeen = false;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === "--") {
      positionals.push(...tokens.slice(index + 1));
      break;
    }
    // Request text starts at the first positional; for id-style commands
    // (`await <id> --timeout-ms 5`) flags may follow positionals.
    if ((positionals.length > 0 && !config.interleaved) || !token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }
    const isLong = token.startsWith("--");
    const body = token.slice(isLong ? 2 : 1);
    const eq = isLong ? body.indexOf("=") : -1;
    const rawKey = eq === -1 ? body : body.slice(0, eq);
    const inline = eq === -1 ? undefined : body.slice(eq + 1);
    const key = spec.aliases[rawKey] ?? rawKey;

    if (key === "raw-args") {
      if (rawSeen) throw new UsageError("Use --raw-args only once.");
      rawSeen = true;
      const value = inline ?? tokens[index + 1];
      if (value === undefined) throw new UsageError("Missing value for --raw-args.");
      const expanded = expandRawArgs(value, spec);
      tokens = [...tokens.slice(0, index), ...expanded, ...tokens.slice(index + (inline === undefined ? 2 : 1))];
      index -= 1;
      continue;
    }
    if (spec.booleans.has(key)) {
      if (inline !== undefined && inline !== "true" && inline !== "false") {
        throw new UsageError(`Invalid value for --${rawKey}: expected true or false.`);
      }
      options[key] = inline !== "false";
      continue;
    }
    if (spec.values.has(key)) {
      const next = inline ?? tokens[index + 1];
      if (next === undefined || next === "" || (inline === undefined && next.startsWith("-"))) {
        throw new UsageError(`Missing value for --${rawKey}.`);
      }
      options[key] = next;
      if (inline === undefined) index += 1;
      continue;
    }
    throw new UsageError(`Unknown option ${token}. Put -- before literal request text.`);
  }
  return { options, positionals, text: positionals.join(" ").trim() };
}
