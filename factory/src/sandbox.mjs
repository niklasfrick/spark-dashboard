// Each agent runs in its own NVIDIA OpenShell sandbox, made for one job and
// deleted after it. The sandbox has no network of its own. OpenShell carries
// out the connections its policy allows, and adds the Claude credential to
// them outside the sandbox, so an agent never holds it.

import { cp, mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { exec, run } from "./exec.mjs";

/** The account or service is the problem, not the job, so the job is not charged for it. */
export class ServiceUnavailable extends Error {}

const LABEL = "app=spark-dashboard-factory";
const ENV = [
  "CI=true",
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
  "DISABLE_AUTOUPDATER=1",
  // OpenShell keeps only PATH from the image's own environment.
  "RUSTUP_HOME=/usr/local/rustup",
  "CARGO_HOME=/home/agent/.cargo",
  "PLAYWRIGHT_BROWSERS_PATH=/opt/browsers",
];

export function createArgs({ openshell }, name, mode) {
  const { cpus, memory } = openshell.limits[mode];
  return [
    "sandbox", "create",
    "--name", name,
    "--from", openshell.image,
    "--policy", join(openshell.policyDir, `${mode}.yaml`),
    "--provider", openshell.provider,
    "--no-auto-providers",
    "--label", LABEL,
    "--cpu", String(cpus),
    "--memory", memory,
    ...ENV.flatMap((pair) => ["--env", pair]),
    "--detach",
  ];
}

export function createSandboxes(config) {
  const { openshell } = config;
  const settings = join(config.workDir, "openshell");
  const env = {
    PATH: process.env.PATH,
    HOME: config.workDir,
    XDG_CONFIG_HOME: settings,
    OPENSHELL_GATEWAY: openshell.gateway,
    OPENSHELL_TELEMETRY_ENABLED: "false",
  };
  const cli = (args, options) => run("openshell", args, { env, ...options });
  const service = (args) =>
    cli(args).catch((error) => {
      throw new ServiceUnavailable(`OpenShell: ${error.message}`);
    });

  return {
    /** Checks the gateway, and removes sandboxes that a stopped factory left behind. */
    async connect() {
      // The client writes beside its certificates, and the host's are mounted read-only.
      await rm(settings, { recursive: true, force: true });
      await mkdir(settings, { recursive: true });
      await cp(openshell.configDir, join(settings, "openshell"), { recursive: true });
      await service(["provider", "get", openshell.provider]);
      const listed = JSON.parse(await service(["sandbox", "list", "--selector", LABEL, "--output", "json"]));
      const names = (listed.sandboxes ?? listed).map((sandbox) => sandbox.name);
      if (names.length) await service(["sandbox", "delete", ...names]);
    },

    /** Gives `use` a new sandbox with a copy of `dir` in it, and deletes the sandbox afterwards. */
    async withSandbox({ mode, dir }, use) {
      const job = basename(dir);
      const name = `factory-${job}`;
      const remote = `/home/agent/${job}`;
      try {
        await service(createArgs(config, name, mode));
        await service(["sandbox", "upload", "--no-git-ignore", name, dir, "/home/agent"]);
        return await use({
          dir: remote,
          exec: (command, { cwd = remote, input, timeoutMs = 300_000 } = {}) =>
            exec(
              "openshell",
              ["sandbox", "exec", "--name", name, "--no-login-shell", "--no-tty", "--workdir", cwd, "--timeout", String(Math.ceil(timeoutMs / 1000)), "--", ...command],
              // The sandbox stops the command. This is for when it does not answer.
              { env, input, timeoutMs: timeoutMs + 60_000 },
            ),
          /** Fetches one file that the agent's side wrote. Check what it is before using it. */
          async download(file) {
            const into = join(dir, "from-sandbox");
            await mkdir(into);
            await cli(["sandbox", "download", name, `${remote}/${file}`, `${into}/`]);
            return join(into, basename(file));
          },
        });
      } finally {
        await cli(["sandbox", "delete", name]).catch(() => {}); // `connect` removes it at the next start.
      }
    },
  };
}
