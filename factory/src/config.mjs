// Reads the factory's settings from the environment. Everything that can be
// wrong in them is reported here, before any work starts.

import { fileURLToPath } from "node:url";

const HOUR = 3_600_000;

const list = (value) => value.split(",").map((s) => s.trim()).filter(Boolean);

export function loadConfig(env) {
  const problems = [];
  const required = (name) => {
    if (!env[name]) problems.push(`${name} is not set`);
    return env[name] ?? "";
  };
  const positive = (name, fallback) => {
    const value = Number(env[name] || fallback);
    if (!(value > 0)) problems.push(`${name} must be a number above zero`);
    return value;
  };

  const config = {
    repo: env.FACTORY_REPO || "niklasfrick/spark-dashboard",
    githubToken: required("FACTORY_GITHUB_TOKEN"),
    githubApi: env.FACTORY_GITHUB_API || "https://api.github.com",
    gitRemote: env.FACTORY_GIT_REMOTE || null,
    maintainers: list(env.FACTORY_MAINTAINERS || "niklasfrick").map((s) => s.toLowerCase()),
    stages: list(env.FACTORY_STAGES || "triage,review,implement,revise"),
    dryRun: env.FACTORY_DRY_RUN !== "false",
    workDir: env.FACTORY_WORK_DIR || "/work",
    pluginDir: env.FACTORY_PLUGIN_DIR || "/opt/plugins",
    openshell: {
      gateway: env.FACTORY_OPENSHELL_GATEWAY || "openshell",
      configDir: env.FACTORY_OPENSHELL_CONFIG_DIR || "/openshell",
      policyDir: fileURLToPath(new URL("../openshell", import.meta.url)),
      image: env.FACTORY_AGENT_IMAGE || "spark-dashboard-factory-agent",
      provider: env.FACTORY_CLAUDE_PROVIDER || "spark-dashboard-claude",
      limits: {
        read: { cpus: 2, memory: "4Gi" },
        write: { cpus: positive("FACTORY_CPUS", 8), memory: env.FACTORY_MEMORY || "16Gi" },
      },
    },
    pollMs: positive("FACTORY_POLL_SECONDS", 120) * 1000,
    maxJobsPerDay: positive("FACTORY_MAX_JOBS_PER_DAY", 40),
    maxReviseRounds: positive("FACTORY_MAX_REVISE_ROUNDS", 2),
    model: env.FACTORY_MODEL || "opus",
    readBudgetUsd: positive("FACTORY_READ_BUDGET_USD", 5),
    writeBudgetUsd: positive("FACTORY_WRITE_BUDGET_USD", 50),
    readTimeoutMs: 0.5 * HOUR,
    writeTimeoutMs: positive("FACTORY_WRITE_TIMEOUT_HOURS", 4) * HOUR,
    candidates: {
      ports: Array.from({ length: positive("FACTORY_CANDIDATE_COUNT", 5) }, (_, n) => positive("FACTORY_CANDIDATE_PORT", 3101) + n),
      gpu: env.FACTORY_CANDIDATE_GPU !== "false",
      url: env.FACTORY_CANDIDATE_URL || null,
      socketVolume: "spark-dashboard-rc-socket",
      socketDir: env.FACTORY_CANDIDATE_SOCKET_DIR || "/candidates",
    },
  };

  for (const stage of config.stages) {
    if (!["triage", "review", "implement", "revise"].includes(stage)) {
      problems.push(`FACTORY_STAGES names an unknown stage: ${stage}`);
    }
  }
  if (problems.length) throw new Error(`Cannot start:\n- ${problems.join("\n- ")}`);
  return config;
}
