#!/usr/bin/env node
// Stand-in for the agy binary. Behaviour is chosen with FAKE_AGY_MODE.
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const mode = process.env.FAKE_AGY_MODE ?? "success";
if (process.env.FAKE_AGY_ARGS_FILE) fs.appendFileSync(process.env.FAKE_AGY_ARGS_FILE, JSON.stringify(argv) + "\n");

if (argv[0] === "--version") {
  console.log("agy 1.5.22");
  process.exit(0);
}
if (argv[0] === "login" && argv[1] === "--status") {
  if (mode === "unauthenticated") {
    console.log("Not signed in");
    process.exit(1);
  }
  console.log("Signed in");
  process.exit(0);
}
if (argv[0] === "models") {
  console.log(
    [
      "gemini-4-neon-xhigh       Gemini 4 Neon (XHigh)",
      "gemini-4-neon-high        Gemini 4 Neon (High)",
      "gemini-4-neon-medium      Gemini 4 Neon (Medium)",
      "gemini-4-neon-low         Gemini 4 Neon (Low)",
      "gemini-4-carbon-high      Gemini 4 Carbon (High)",
      "gemini-4-carbon-medium    Gemini 4 Carbon (Medium)",
      "gemini-4-carbon-low       Gemini 4 Carbon (Low)",
      "gemini-4-hydrogen-xhigh   Gemini 4 Hydrogen (XHigh)",
      "gemini-4-hydrogen-high    Gemini 4 Hydrogen (High)",
      "gemini-4-hydrogen-medium  Gemini 4 Hydrogen (Medium)",
      "gemini-4-hydrogen-low     Gemini 4 Hydrogen (Low)",
      "gemini-pro-orchestrator-neon  Orchestrator (Neon)"
    ].join("\n")
  );
  process.exit(0);
}
if (argv[0] !== "-p") {
  console.error(`fake agy: unsupported ${argv.join(" ")}`);
  process.exit(2);
}

const prompt = argv[1];
const flag = (name) => {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
};
const conversation = flag("--conversation") ?? "conv-" + Math.random().toString(36).slice(2, 8);
const envelope = (extra) =>
  JSON.stringify({
    conversation_id: conversation,
    status: "SUCCESS",
    response: "",
    duration_seconds: 1.5,
    num_turns: 1,
    usage: { input_tokens: 100, output_tokens: 20, thinking_tokens: 5 },
    ...extra
  });

const delay = Number(process.env.FAKE_AGY_DELAY_MS ?? 0);
setTimeout(() => {
  switch (mode) {
    case "review-approve":
      console.log(envelope({ structured_output: { verdict: "approve", summary: "Looks correct.", findings: [], next_steps: [] }, response: "done" }));
      break;
    case "review-findings":
      console.log(
        envelope({
          response: "```json\n" +
            JSON.stringify({
              verdict: "needs-attention",
              summary: "One bug.",
              findings: [
                { severity: "low", title: "Nit", body: "Minor.", file: "a.txt", line_start: 1, line_end: 1, confidence: 0.4, recommendation: "Tidy." },
                { severity: "high", title: "Wrong value", body: "Returns 2 instead of 1.", file: "a.txt", line_start: 1, line_end: 1, confidence: 0.9, recommendation: "Fix." }
              ],
              next_steps: ["Add a test"]
            }) +
            "\n```"
        })
      );
      break;
    case "review-invalid":
      console.log(envelope({ response: "I think it is fine." }));
      break;
    case "denied":
      console.error('jetski: no output produced — a tool required the "read_file" permission that headless mode cannot prompt for, so it was auto-denied.');
      console.log(envelope({ response: "", denied_actions: [{ action: "read_file", display_name: "ReadFile" }] }));
      break;
    case "timeout":
      console.error("DEADLINE_EXCEEDED");
      console.log(envelope({ status: "ERROR", finished_reason: "print_timeout" }));
      process.exit(3);
      break;
    case "write": {
      fs.writeFileSync(path.join(process.cwd(), "agy-made.txt"), "hello\n");
      console.log(envelope({ response: "Status: DONE\nCreated agy-made.txt" }));
      break;
    }
    case "echo-prompt":
      console.log(envelope({ response: prompt }));
      break;
    default:
      console.log(envelope({ response: `Status: DONE\nHandled ${Buffer.byteLength(prompt)} bytes.` }));
  }
}, delay);
