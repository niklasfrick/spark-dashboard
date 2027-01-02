// The factory's loop. It polls GitHub, so the server needs no open port.
//
//   node src/main.mjs          keep running
//   node src/main.mjs --once   look once, do what is due, and stop

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";
import { createGit } from "./git.mjs";
import { createGitHub } from "./github.mjs";
import { createJobs } from "./jobs.mjs";
import { ServiceUnavailable, createSandboxes } from "./sandbox.mjs";
import * as select from "./select.mjs";
import { openState } from "./state.mjs";

const SERVICE_PAUSE_MS = 30 * 60_000;
const FAILED = new Set(["failure", "timed_out"]);

const log = (entry) => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));

async function failedJobs(github, sha) {
  const runs = await github.workflowRuns(sha);
  if (runs.some((run) => run.status !== "completed")) return [];
  const failed = runs.filter((run) => FAILED.has(run.conclusion));
  const jobs = (await Promise.all(failed.map((run) => github.jobs(run.id)))).flat();
  return jobs.filter((job) => FAILED.has(job.conclusion)).map((job) => job.name);
}

/** Yields the jobs that are due, oldest issue or pull request first. */
export async function* due(stages, github, ctx) {
  const pulls = (await github.openPulls()).sort((a, b) => a.number - b.number);
  const issues = (await github.openIssuesAndPulls()).filter((i) => !i.pull_request).sort((a, b) => a.number - b.number);

  for (const issue of stages.includes("triage") ? issues : []) {
    const comments = await github.comments(issue.number);
    if (select.needsTriage(issue, comments, ctx)) {
      yield { stage: "triage", key: `triage:${issue.number}:${comments.length}`, input: { issue, comments, openIssues: issues } };
    }
  }
  for (const pull of pulls) {
    const ours = select.factoryIssue(pull, ctx) !== null;
    if (!stages.includes("review") && !(ours && stages.includes("revise"))) continue;
    const [comments, reviews] = [await github.comments(pull.number), await github.reviews(pull.number)];
    if (stages.includes("review") && select.needsReview(pull, comments, reviews, ctx)) {
      yield { stage: "review", key: `review:${pull.number}:${pull.head.sha}:${comments.length}`, input: { pull, comments, reviews } };
    }
    if (ours && stages.includes("revise")) {
      const reason = select.revisionReason(pull, { comments, reviews, failedJobs: await failedJobs(github, pull.head.sha) }, ctx);
      if (reason) yield { stage: "revise", key: `revise:${pull.number}:${pull.head.sha}:${comments.length}`, input: { pull, reason } };
    }
  }
  for (const issue of stages.includes("implement") ? issues : []) {
    if (select.needsImplementation(issue, pulls, ctx)) {
      yield { stage: "implement", key: `implement:${issue.number}`, input: { issue, comments: await github.comments(issue.number) } };
    }
  }
}

/** Works until nothing is due. It looks again after every job, so each one sees fresh data. */
export async function tick(stages, { config, github, git, jobs, state, ctx }) {
  for (;;) {
    let worked = false;
    for await (const { stage, key, input } of due(stages, github, ctx)) {
      const number = (input.issue ?? input.pull).number;
      if (!state.mayTry(key)) continue;
      if (config.dryRun) {
        log({ dryRun: true, would: stage, number });
        continue;
      }
      if (state.jobsToday() >= config.maxJobsPerDay) {
        log({ stopped: "daily job limit reached", limit: config.maxJobsPerDay });
        return;
      }
      log({ job: `${stage}-${number}`, started: true });
      await state.countJob();
      try {
        await git.sync();
        await jobs[stage](input);
        await state.succeeded(key);
        worked = true;
      } catch (error) {
        if (error instanceof ServiceUnavailable) throw error;
        log({ job: `${stage}-${number}`, error: error.message });
        const last = await state.failed(key, error.message);
        if (last && stage === "implement") {
          await jobs.gaveUp(input.issue);
          await state.succeeded(key);
        }
      }
      break;
    }
    if (!worked) return;
  }
}

async function main() {
  const config = loadConfig(process.env);
  const github = createGitHub({ api: config.githubApi, repo: config.repo, token: config.githubToken });
  const state = await openState(join(config.workDir, "state.json"));
  const ctx = {
    login: await github.login(),
    repo: config.repo,
    maintainers: config.maintainers,
    maxReviseRounds: config.maxReviseRounds,
    since: state.since,
  };
  log({ started: true, login: ctx.login, repo: config.repo, stages: config.stages, dryRun: config.dryRun, newSince: ctx.since });

  const { connect, withSandbox } = createSandboxes(config);
  // A dry run needs no OpenShell, so what the factory would do can be seen first.
  if (!config.dryRun) await connect();

  const once = process.argv.includes("--once");
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Two lanes, so an implementation that takes hours does not hold up triage.
  const lane = async (stages) => {
    const git = createGit(config, stages[0]);
    const jobs = createJobs({ config, github, git, withSandbox, ctx, log });
    for (;;) {
      let pause = config.pollMs;
      try {
        await tick(stages, { config, github, git, jobs, state, ctx });
      } catch (error) {
        log({ lane: stages, error: error.message });
        if (error instanceof ServiceUnavailable) pause = SERVICE_PAUSE_MS;
        if (once) process.exitCode = 1;
      }
      if (once) return;
      await sleep(pause);
    }
  };
  const lanes = [["triage", "review"], ["revise", "implement"]]
    .map((stages) => stages.filter((stage) => config.stages.includes(stage)))
    .filter((stages) => stages.length);
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));
  await Promise.all(lanes.map(lane));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
