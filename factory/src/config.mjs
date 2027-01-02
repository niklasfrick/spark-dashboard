// Reads the factory's settings from the environment. Everything that can be
// wrong in them is reported here, before any work starts.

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
    // Unset outside the container, where agents run as the current user.
    agentUid: env.FACTORY_AGENT_UID ? Number(env.FACTORY_AGENT_UID) : null,
    agentHome: env.FACTORY_AGENT_HOME || "/home/agent",
    readerUid: env.FACTORY_READER_UID ? Number(env.FACTORY_READER_UID) : null,
    readerHome: env.FACTORY_READER_HOME || "/home/reader",
    pollMs: positive("FACTORY_POLL_SECONDS", 120) * 1000,
    maxJobsPerDay: positive("FACTORY_MAX_JOBS_PER_DAY", 40),
    maxReviseRounds: positive("FACTORY_MAX_REVISE_ROUNDS", 2),
    model: env.FACTORY_MODEL || "opus",
    readBudgetUsd: positive("FACTORY_READ_BUDGET_USD", 5),
    writeBudgetUsd: positive("FACTORY_WRITE_BUDGET_USD", 50),
    readTimeoutMs: 0.5 * HOUR,
    writeTimeoutMs: positive("FACTORY_WRITE_TIMEOUT_HOURS", 4) * HOUR,
    // Only these reach an agent. The GitHub token is deliberately not among them.
    claudeAuth: Object.fromEntries(
      ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"]
        .filter((name) => env[name])
        .map((name) => [name, env[name]]),
    ),
  };

  if (!config.claudeAuth.CLAUDE_CODE_OAUTH_TOKEN && !config.claudeAuth.ANTHROPIC_API_KEY) {
    problems.push("set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY");
  }
  for (const stage of config.stages) {
    if (!["triage", "review", "implement", "revise"].includes(stage)) {
      problems.push(`FACTORY_STAGES names an unknown stage: ${stage}`);
    }
  }
  if (problems.length) throw new Error(`Cannot start:\n- ${problems.join("\n- ")}`);
  return config;
}
