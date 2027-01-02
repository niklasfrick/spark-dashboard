// The Docker commands the deployer needs.

import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { candidateName, runArgs } from "./candidates.mjs";
import { exec, run } from "./exec.mjs";

const BUILD_TIMEOUT_MS = 3_600_000;
const HEALTH_TIMEOUT_MS = 90_000;

export function createDocker(config) {
  const env = { PATH: process.env.PATH, HOME: config.workDir };
  const docker = (args, options = {}) => run("docker", args, { env, ...options });

  const remove = async (number) => {
    await exec("docker", ["rm", "--force", candidateName(number)], { env });
  };

  return {
    async running() {
      const format = '{{.Label "factory.candidate"}} {{.Label "factory.sha"}} {{.Label "factory.port"}}';
      const output = await docker(["ps", "--all", "--filter", "label=factory.candidate", "--format", format]);
      return output.split("\n").filter(Boolean).map((line) => {
        const [number, sha, port] = line.split(" ");
        return { number: Number(number), sha, port: Number(port) };
      });
    },

    /** Builds from an archive on stdin, so nothing from the branch is unpacked here. */
    async build({ number, sha }, git) {
      const archive = join(config.workDir, `candidate-${number}.tar`);
      await git.archive(sha, archive);
      try {
        await docker(
          ["build", "--quiet", "--file", "deploy/docker/Dockerfile", "--tag", `${candidateName(number)}:${sha}`,
            "--build-arg", `VCS_REF=${sha}`, "--build-arg", `VERSION=rc-${number}`, "-"],
          { input: await readFile(archive), timeoutMs: BUILD_TIMEOUT_MS },
        );
      } finally {
        await rm(archive, { force: true });
      }
    },

    /** Replaces the candidate. Its saved dashboards stay, as they do in an upgrade. */
    async start(candidate) {
      await remove(candidate.number);
      await docker(runArgs(candidate, config.candidates));
      const name = candidateName(candidate.number);
      const deadline = Date.now() + HEALTH_TIMEOUT_MS;
      for (;;) {
        const health = (await docker(["inspect", "--format", "{{.State.Health.Status}} {{.RestartCount}}", name])).trim();
        if (health.startsWith("healthy")) return;
        if (Date.now() > deadline || Number(health.split(" ")[1]) > 2) {
          const { stdout, stderr } = await exec("docker", ["logs", "--tail", "20", name], { env });
          await remove(candidate.number);
          throw new Error(`The candidate did not become healthy: ${(stdout + stderr).slice(-800)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    },

    /** Deletes a candidate with its saved dashboards, and its images except `keep`. */
    async clean(number, keep = null) {
      const name = candidateName(number);
      if (!keep) {
        await remove(number);
        await exec("docker", ["volume", "rm", "--force", name], { env });
      }
      const tags = (await docker(["images", "--format", "{{.Tag}}", name])).split("\n").filter((tag) => tag && tag !== keep);
      if (tags.length) await docker(["rmi", "--force", ...tags.map((tag) => `${name}:${tag}`)]);
    },
  };
}
