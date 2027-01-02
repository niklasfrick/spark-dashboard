// Starts Claude Code for one job, in a sandbox. There are two kinds of run:
//
// - `read` handles text from strangers. It can only read the folders it is
//   given, has no shell and no network tool, and ignores project settings.
// - `write` implements work a maintainer approved. It has every tool, and the
//   sandbox's policy is what holds it in.

import { join } from "node:path";
import { ServiceUnavailable } from "./sandbox.mjs";

const TIMED_OUT = 124;
const SERVICE_PROBLEM = /authentication|not signed in|log ?in|api key|usage limit|limit reached|rate limit|overloaded|credit balance|connection error|API Error: (401|403|429|5\d\d)/i;

export function agentArgs(config, { mode, schema, dirs = [] }) {
  const common = [
    "--print",
    "--output-format", "json",
    "--json-schema", JSON.stringify(schema),
    "--strict-mcp-config",
    "--no-session-persistence",
    "--model", config.model,
  ];
  if (mode === "read") {
    return [
      ...common,
      "--restricted",
      "--permission-mode", "dontAsk",
      "--tools", "Read,Grep,Glob",
      "--max-budget-usd", String(config.readBudgetUsd),
      ...dirs.flatMap((dir) => ["--add-dir", dir]),
    ];
  }
  return [
    ...common,
    "--permission-mode", "bypassPermissions",
    "--max-budget-usd", String(config.writeBudgetUsd),
    "--plugin-dir", join(config.pluginDir, "pstack"),
    "--plugin-dir", join(config.pluginDir, "impeccable"),
  ];
}

export async function runAgent(config, sandbox, { mode, cwd, prompt, schema, dirs }) {
  const timeoutMs = mode === "read" ? config.readTimeoutMs : config.writeTimeoutMs;
  const { code, stdout, stderr } = await sandbox.exec(["claude", ...agentArgs(config, { mode, schema, dirs })], { cwd, input: prompt, timeoutMs });
  if (code === TIMED_OUT) throw new Error(`Claude Code was stopped after ${timeoutMs / 60_000} minutes`);
  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    throw new Error(`Claude Code exited with ${code} and no result: ${(stderr || stdout).slice(-500)}`);
  }
  // A failed API call reports subtype "success" too, so is_error is what counts.
  if (result.is_error || !result.structured_output) {
    const reason = String(result.result ?? result.subtype);
    const Kind = SERVICE_PROBLEM.test(reason) && result.terminal_reason === "api_error" ? ServiceUnavailable : Error;
    throw new Kind(`Claude Code gave no usable result: ${reason.slice(0, 500)}`);
  }
  return { output: result.structured_output, costUsd: result.total_cost_usd };
}
