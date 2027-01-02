// Decides which pull requests should be running as release candidates, and how.

import { ownMarkers } from "./markers.mjs";
import { USER_TEST } from "./select.mjs";

/**
 * The ready state of one pull request: null when it should not run at all,
 * otherwise whether its current head may be built, and why not yet.
 *
 * A candidate runs on the maintainer's hardware, so the code has to be theirs
 * to trust. A branch in this repository needs the label. A fork also needs a
 * maintainer to name the commit, because its owner can push after the label.
 */
export function candidateState(pull, { comments, reviews, runs }, ctx) {
  if (!pull.labels.some((label) => label.name === USER_TEST)) return null;
  const { sha } = pull.head;

  if (pull.head.repo?.full_name !== ctx.repo) {
    const named = comments.some((comment) => {
      const commit = /^\/factory test ([0-9a-f]{7,40})\b/.exec(comment.body ?? "")?.[1];
      return commit && sha.startsWith(commit) && ctx.maintainers.includes(comment.user?.login?.toLowerCase());
    });
    if (!named) return { ready: false, why: `a maintainer has to comment "/factory test ${sha.slice(0, 7)}"` };
  }
  if (!runs.length || runs.some((run) => run.status !== "completed")) return { ready: false, why: "CI has not finished" };
  if (runs.some((run) => !["success", "skipped", "neutral"].includes(run.conclusion))) return { ready: false, why: "CI failed" };
  if (ctx.reviewed) {
    const review = ownMarkers(reviews, ctx.login, "review").at(-1);
    if (review?.sha !== sha) return { ready: false, why: "the review has not finished" };
    if (review.verdict === "changes-needed") return { ready: false, why: "the review asks for changes" };
  }
  return { ready: true };
}

/** The port a candidate keeps, or the lowest free one. Undefined when all are taken. */
export function pickPort(number, running, ports) {
  const own = running.find((candidate) => candidate.number === number);
  if (own) return own.port;
  const taken = new Set(running.map((candidate) => candidate.port));
  return ports.find((port) => !taken.has(port));
}

export const candidateName = (number) => `spark-dashboard-rc-${number}`;

/** `docker run` arguments: what docker.md gives the real dashboard, with less access. */
export function runArgs({ number, sha, port }, { gpu, socketVolume }) {
  const name = candidateName(number);
  return [
    "run", "--detach", "--name", name,
    "--label", `factory.candidate=${number}`, "--label", `factory.sha=${sha}`, "--label", `factory.port=${port}`,
    "--restart", "unless-stopped",
    // Engines are found by process and reached on the host's network.
    "--network", "host", "--pid", "host",
    ...(gpu ? ["--gpus", "all"] : ["--env", "SPARK_DASHBOARD_DEMO=true"]),
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--memory", "4g", "--pids-limit", "512",
    "--health-interval", "5s",
    "--volume", `${name}:/var/lib/spark-dashboard`,
    // Not the real Docker socket, which would give the candidate the whole machine.
    "--volume", `${socketVolume}:/var/run:ro`,
    "--env", `SPARK_DASHBOARD_PORT=${port}`,
    `${name}:${sha}`,
  ];
}

/** The "To test" section of a pull request's text, if it has one. */
export const testSteps = (body) => /^## To test\s*\n([\s\S]*?)(?=^## |^---|\nCloses #|(?![\s\S]))/m.exec(body ?? "")?.[1].trim() ?? "";
