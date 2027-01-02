// Starts Claude Code for one job. There are two kinds of run:
//
// - `read` handles text from strangers. It can only read the folders it is
//   given, has no shell and no network tool, and ignores project settings.
// - `write` implements work a maintainer approved. It has every tool, and the
//   container plus the egress proxy are what hold it in.

import { join } from "node:path";
import { exec } from "./exec.mjs";

/** The account or service is the problem, not the job, so the job is not charged for it. */
export class ServiceUnavailable extends Error {}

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

export function agentEnv(config, mode, base = process.env) {
  const passed = ["PATH", "LANG", "HTTPS_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS", "RUSTUP_HOME", "CARGO_HOME", "CARGO_TARGET_DIR", "PLAYWRIGHT_BROWSERS_PATH"];
  return {
    ...Object.fromEntries(passed.filter((name) => base[name]).map((name) => [name, base[name]])),
    ...config.claudeAuth,
    HOME: mode === "read" ? config.readerHome : config.agentHome,
    CI: "true",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
  };
}

/**
 * Stops what a writing agent left running, such as a dev server it detached.
 * Only one writing agent runs at a time, and readers have their own user.
 */
const stopEverythingOf = (uid) => exec("bash", ["-c", "kill -KILL -1"], { uid, env: { PATH: process.env.PATH } });

export async function runAgent(config, { mode, cwd, prompt, schema, dirs }) {
  const uid = mode === "read" ? config.readerUid : config.agentUid;
  const { code, stdout, stderr } = await exec("claude", agentArgs(config, { mode, schema, dirs }), {
    cwd,
    uid,
    env: agentEnv(config, mode),
    input: prompt,
    timeoutMs: mode === "read" ? config.readTimeoutMs : config.writeTimeoutMs,
  }).finally(() => mode === "write" && uid != null && stopEverythingOf(uid));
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
