// Keeps release candidates running on this machine, so a person can try a
// change before merging it. It has the Docker socket, so no agent runs here.
//
//   node src/deploy.mjs          keep running
//   node src/deploy.mjs --once   look once and stop

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { candidateState, pickPort, testSteps } from "./candidates.mjs";
import { loadConfig } from "./config.mjs";
import { createDocker } from "./docker.mjs";
import { createGit } from "./git.mjs";
import { createGitHub } from "./github.mjs";
import { FOOTER } from "./jobs.mjs";
import { marker, ownMarkers } from "./markers.mjs";
import { serveSocket } from "./socket.mjs";
import { openState } from "./state.mjs";

const log = (entry) => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));

const where = (port, { url }) => (url ? url.replace("{port}", port) : `port ${port} of the factory's server`);

export async function reconcile({ config, github, git, docker, state, ctx, log }) {
  const pulls = (await github.openPulls()).sort((a, b) => a.number - b.number);
  const wanted = new Map();
  for (const pull of pulls) {
    // Cheap first: most pull requests do not ask for a candidate.
    if (candidateState(pull, { comments: [], reviews: [], runs: [] }, ctx) === null) continue;
    const comments = await github.comments(pull.number);
    const input = { comments, reviews: await github.reviews(pull.number), runs: await github.workflowRuns(pull.head.sha) };
    wanted.set(pull.number, { pull, comments, ...candidateState(pull, input, ctx) });
  }

  for (const { number } of await docker.running()) {
    if (wanted.has(number)) continue;
    log({ candidate: number, [config.dryRun ? "would" : "did"]: "remove" });
    if (!config.dryRun) await docker.clean(number);
  }

  for (const [number, { pull, comments, ready, why }] of wanted) {
    const { sha } = pull.head;
    const running = await docker.running();
    const current = running.find((candidate) => candidate.number === number);
    const key = `deploy:${number}:${sha}`;
    if (!ready) {
      log({ candidate: number, waiting: why });
      continue;
    }
    if (current?.sha !== sha) {
      if (!state.mayTry(key)) continue;
      const port = pickPort(number, running, config.candidates.ports);
      if (!port) {
        log({ candidate: number, waiting: "every candidate port is taken" });
        continue;
      }
      if (config.dryRun) {
        log({ candidate: number, would: "deploy", sha, port });
        continue;
      }
      log({ candidate: number, building: sha });
      try {
        await git.sync();
        await git.fetchPull(number, sha);
        await docker.build({ number, sha }, git);
        await docker.start({ number, sha, port });
        await docker.clean(number, sha);
        await state.succeeded(key);
        log({ candidate: number, started: sha, port });
      } catch (error) {
        log({ candidate: number, error: error.message });
        if (await state.failed(key, error.message)) {
          await github.comment(number, `## Release candidate failed\n\nCommit ${sha.slice(0, 7)} did not build or start after three attempts. The deployer's log on the server says why.${FOOTER}${marker("candidate", { sha, ok: "no" })}`);
        }
        continue;
      }
    }
    // Checked apart from the start, so a comment that failed to post is posted later.
    if (!config.dryRun && ownMarkers(comments, ctx.login, "candidate").at(-1)?.sha !== sha) {
      const { port } = (await docker.running()).find((candidate) => candidate.number === number);
      const steps = testSteps(pull.body);
      await github.comment(number, `## Ready to test\n\nCommit ${sha.slice(0, 7)} is running at ${where(port, config.candidates)}.${steps ? `\n\n${steps}` : ""}\n\nComment \`/factory\` and what to change, or merge. It is removed when this pull request closes.${FOOTER}${marker("candidate", { sha, ok: "yes" })}`);
    }
  }
}

async function main() {
  const config = loadConfig(process.env);
  const github = createGitHub({ api: config.githubApi, repo: config.repo, token: config.githubToken });
  const state = await openState(join(config.workDir, "deploy-state.json"));
  const ctx = { login: await github.login(), repo: config.repo, maintainers: config.maintainers, reviewed: config.stages.includes("review") };
  await serveSocket(join(config.candidates.socketDir, "docker.sock"));
  log({ started: true, ports: config.candidates.ports, gpu: config.candidates.gpu, dryRun: config.dryRun });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));

  const services = { config, github, git: createGit(config, "deploy"), docker: createDocker(config), state, ctx, log };
  for (;;) {
    await reconcile(services).catch((error) => log({ error: error.message }));
    if (process.argv.includes("--once")) process.exit(0);
    await new Promise((resolve) => setTimeout(resolve, config.pollMs));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
