// The four jobs. Each one gathers input, runs an agent, checks what came back
// and only then writes to GitHub.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runAgent } from "./agent.mjs";
import { bundleFrom, cloneIn } from "./git.mjs";
import { marker } from "./markers.mjs";
import { SCHEMAS, commitProblems, isConventional, publishable, renderReview } from "./output.mjs";
import { STATE_LABELS, USER_TEST, implementationInput, triageLabel } from "./select.mjs";

const MAX_DIFF = 600_000;
export const FOOTER = "\n\n---\n_Posted by the [software factory](https://github.com/niklasfrick/spark-dashboard/tree/main/factory). A maintainer makes every decision to merge or close._\n";

const promptFile = (name) => readFile(new URL(`../prompts/${name}.md`, import.meta.url), "utf8");

const post = ({ user, body, created_at, submitted_at, path, line }) => ({
  author: user?.login,
  at: created_at ?? submitted_at,
  ...(path && { path, line }),
  body,
});

export function createJobs({ config, github, git, withSandbox, ctx, log }) {
  const safe = (markdown) => publishable(markdown, [config.githubToken]);

  async function setState(item, label) {
    const current = item.labels.map((l) => l.name);
    if (!current.includes(label)) await github.addLabels(item.number, [label]);
    for (const old of STATE_LABELS) {
      if (old !== label && current.includes(old)) await github.removeLabel(item.number, old);
    }
  }

  /**
   * Runs a read-only agent in a copy of main, with its input in files beside it.
   * `prepare` may add folders. It returns a label and a path for each, and a
   * relative path is one in the job's folder.
   */
  async function readRun(name, files, prepare = async () => []) {
    const dir = await git.freshDir(name);
    const context = join(dir, "context");
    await git.exportTree("main", join(dir, "repo"));
    await mkdir(context);
    for (const [file, content] of Object.entries(files)) await writeFile(join(context, file), content);
    const folders = [["Input", "context"], ...(await prepare(dir))];
    const kind = name.split("-")[0];
    const text = await promptFile(kind);
    const { output, costUsd } = await withSandbox({ mode: "read", dir }, (sandbox) => {
      const cwd = join(sandbox.dir, "repo");
      const placed = folders.map(([label, path]) => [label, resolve(sandbox.dir, path)]);
      const prompt = `${text}\n\n## Folders\n\n- Repository at \`main\`: ${cwd}\n${placed.map(([label, path]) => `- ${label}: ${path}\n`).join("")}`;
      return runAgent(config, sandbox, { mode: "read", cwd, prompt, schema: SCHEMAS[kind], dirs: placed.map(([, path]) => path) });
    });
    log({ job: name, costUsd });
    return output;
  }

  /** Runs a writing agent in its own clone and returns commits that passed the checks. */
  async function writeRun(name, startRef, input) {
    const branch = "work";
    const startSha = await git.resolve(startRef);
    const dir = await git.freshDir(name);
    await git.bundle(startRef, join(dir, "start.bundle"));
    const kind = name.split("-")[0];
    const prompt = `/pstack:poteto-mode ${await promptFile(kind)}\n\n## Input\n\n\`\`\`json\n${JSON.stringify(input, null, 2)}\n\`\`\`\n`;
    const { output, costUsd, bundle } = await withSandbox({ mode: "write", dir }, async (sandbox) => {
      await cloneIn(sandbox, { bundle: "start.bundle", ref: startRef, branch, login: ctx.login });
      const result = await runAgent(config, sandbox, { mode: "write", cwd: join(sandbox.dir, "repo"), prompt, schema: SCHEMAS[kind] });
      return { ...result, bundle: result.output.outcome === "done" ? await bundleFrom(sandbox, { branch, startSha }) : null };
    });
    log({ job: name, costUsd, outcome: output.outcome });
    if (output.outcome !== "done") return { output };
    const work = bundle ? await git.collect(bundle, branch, startSha) : { head: startSha, subjects: [], files: [] };
    const problems = commitProblems(work);
    if (await git.versionsDiffer(startSha, work.head)) problems.push("changes a version that release-please owns");
    if (problems.length) throw new Error(`The agent's commits were refused: ${problems.join("; ")}`);
    return { output, head: work.head };
  }

  async function blocked(issue, body) {
    await github.comment(issue.number, `${safe(body)}${FOOTER}${marker("blocked")}`);
    await setState(issue, "needs-info");
  }

  return {
    async triage({ issue, comments, openIssues }) {
      const result = await readRun(`triage-${issue.number}`, {
        "issue.json": JSON.stringify({
          number: issue.number,
          title: issue.title,
          author: issue.user.login,
          labels: issue.labels.map((l) => l.name),
          body: issue.body,
          comments: comments.map(post),
        }, null, 2),
        "open-issues.json": JSON.stringify(openIssues.map(({ number, title }) => ({ number, title })), null, 2),
      });
      await github.comment(issue.number, `${safe(result.comment)}${FOOTER}${marker("triage", { outcome: result.outcome })}`);
      const labels = issue.labels.map((l) => l.name);
      if (!labels.includes(result.category)) await github.addLabels(issue.number, [result.category]);
      await setState(issue, triageLabel(result.outcome, issue.user, ctx));
    },

    async review({ pull, comments, reviews }) {
      await git.fetchPull(pull.number, pull.head.sha);
      const [diff, commits, inline] = [
        await git.diff(pull.base.sha, pull.head.sha),
        await git.log(pull.base.sha, pull.head.sha),
        await github.reviewComments(pull.number),
      ];
      const result = await readRun(
        `review-${pull.number}`,
        {
          "pull-request.json": JSON.stringify({
            number: pull.number,
            title: pull.title,
            author: pull.user.login,
            body: pull.body,
            discussion: [...comments, ...reviews, ...inline].map(post).filter((p) => p.body),
          }, null, 2),
          "commits.txt": commits,
          "changes.diff": diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n[cut at ${MAX_DIFF} characters; read the rest in the pull request's files]\n` : diff,
        },
        async (dir) => {
          await git.exportUntrusted(pull.head.sha, join(dir, "head"));
          return [
            ["The pull request's files", "head"],
            ["pstack skills", join(config.pluginDir, "pstack")],
            ["impeccable skill", join(config.pluginDir, "impeccable", "skills", "impeccable")],
          ];
        },
      );
      await github.review(
        pull.number,
        pull.head.sha,
        `${safe(renderReview(result))}${FOOTER}${marker("review", { sha: pull.head.sha, verdict: result.verdict })}`,
      );
      const author = pull.user.login;
      if (author !== ctx.login && !ctx.maintainers.includes(author.toLowerCase())) {
        await setState(pull, result.verdict === "needs-info" ? "needs-info" : "ready-for-human");
      }
    },

    async implement({ issue, comments }) {
      const { output, head } = await writeRun(
        `implement-${issue.number}`,
        "main",
        implementationInput(issue, comments, ctx),
      );
      if (!head) return blocked(issue, `## Blocked\n\n${output.body}`);
      if (!isConventional(output.title)) throw new Error(`The pull request title is not a Conventional Commit: "${output.title}"`);
      const type = /^[a-z]+/.exec(output.title)[0];
      let branch = `${type}/issue-${issue.number}`;
      for (let n = 2; await git.branchExists(branch); n++) branch = `${type}/issue-${issue.number}-${n}`;
      await git.push(head, branch);
      const pull = await github.openPull({
        title: safe(output.title),
        head: branch,
        base: "main",
        body: `${safe(output.body)}${output.userTest ? `\n\n## To test\n\n${safe(output.userTest)}` : ""}\n\nCloses #${issue.number}${FOOTER}`,
      });
      if (output.userTest) await github.addLabels(pull.number, [USER_TEST]);
      await github.removeLabel(issue.number, "ready-for-agent");
      log({ job: `implement-${issue.number}`, opened: pull.html_url });
    },

    async revise({ pull, reason }) {
      await git.fetchPull(pull.number, pull.head.sha);
      const { output, head } = await writeRun(`revise-${pull.number}`, `refs/factory/pull-${pull.number}`, {
        pullRequest: pull.number,
        title: pull.title,
        body: pull.body,
        reason,
      });
      if (head) await git.push(head, pull.head.ref);
      if (head && output.userTest && !pull.labels.some((l) => l.name === USER_TEST)) {
        await github.addLabels(pull.number, [USER_TEST]);
      }
      const heading = head ? "## Revised" : "## Not changed";
      await github.comment(
        pull.number,
        `${heading}\n\n${safe(output.body)}${FOOTER}${marker("revise", { kind: reason.kind, sha: pull.head.sha })}`,
      );
    },

    /** Hands an issue back after the last allowed attempt. */
    gaveUp: (issue) =>
      blocked(issue, "## Blocked\n\nThe factory tried this three times and did not get a result it could open a pull request with. The server's log says why. Reply here, or put `ready-for-agent` back to try again."),
  };
}
