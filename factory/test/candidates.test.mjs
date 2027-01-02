import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import http from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { candidateState, pickPort, runArgs, testSteps } from "../src/candidates.mjs";
import { reconcile } from "../src/deploy.mjs";
import { marker } from "../src/markers.mjs";
import { mayAsk, serveSocket } from "../src/socket.mjs";

const ctx = { login: "bot", repo: "o/r", maintainers: ["niklas"], reviewed: true };
const SHA = "abcdef1234567890";
const pull = (over = {}) => ({
  number: 9, body: "## Why\n\nx\n\n## To test\n\n1. Look.\n\nCloses #7", labels: [{ name: "user-test" }],
  head: { sha: SHA, ref: "feat/issue-7", repo: { full_name: "o/r" } }, ...over,
});
const green = [{ status: "completed", conclusion: "success" }];
const reviewed = (verdict, sha = SHA) => [{ user: { login: "bot" }, body: marker("review", { sha, verdict }), submitted_at: "t" }];
const input = (over = {}) => ({ comments: [], reviews: reviewed("looks-good"), runs: green, ...over });

test("a candidate needs the label, green CI and a review without blocking findings", () => {
  assert.equal(candidateState(pull({ labels: [] }), input(), ctx), null);
  assert.equal(candidateState(pull(), input(), ctx).ready, true);
  for (const over of [
    { runs: [] },
    { runs: [{ status: "in_progress" }] },
    { runs: [{ status: "completed", conclusion: "failure" }] },
    { reviews: [] },
    { reviews: reviewed("looks-good", "old") },
    { reviews: reviewed("changes-needed") },
  ]) {
    assert.equal(candidateState(pull(), input(over), ctx).ready, false, JSON.stringify(over));
  }
});

test("a fork runs only at the commit a maintainer named", () => {
  const fork = pull({ head: { sha: SHA, ref: "x", repo: { full_name: "stranger/r" } } });
  const says = (login, body) => input({ comments: [{ user: { login }, body }] });
  assert.equal(candidateState(fork, input(), ctx).ready, false);
  assert.equal(candidateState(fork, says("stranger", "/factory test abcdef1"), ctx).ready, false);
  assert.equal(candidateState(fork, says("niklas", "/factory test 1111111"), ctx).ready, false);
  assert.equal(candidateState(fork, says("Niklas", "/factory test abcdef1"), ctx).ready, true);
});

test("a candidate keeps its port, and a new one gets the lowest free", () => {
  const running = [{ number: 9, port: 3102 }, { number: 8, port: 3101 }];
  assert.equal(pickPort(9, running, [3101, 3102, 3103]), 3102);
  assert.equal(pickPort(10, running, [3101, 3102, 3103]), 3103);
  assert.equal(pickPort(10, running, [3101, 3102]), undefined);
});

test("a candidate never gets the real Docker socket", () => {
  const args = runArgs({ number: 9, sha: SHA, port: 3101 }, { gpu: true, socketVolume: "v" }).join(" ");
  assert.doesNotMatch(args, /docker\.sock|privileged/);
  assert.match(args, /--gpus all/);
  assert.match(args, /v:\/var\/run:ro/);
});

test("the test steps are read from the pull request", () => {
  assert.equal(testSteps(pull().body), "1. Look.");
  assert.equal(testSteps("## Why\n\nx"), "");
  assert.equal(testSteps("## To test\n\n1. A\n2. B"), "1. A\n2. B");
});

test("the candidates' socket answers lookups and refuses control", async (t) => {
  for (const url of ["/v1.47/containers/json?all=1", "/containers/abc/json", "/v1.47/containers/abc/top?ps_args=x", "/_ping"]) assert.ok(mayAsk("GET", url), url);
  for (const [method, url] of [["POST", "/containers/create"], ["GET", "/containers/abc/archive?path=/"], ["GET", "/containers/abc/export"], ["POST", "/containers/abc/json"], ["GET", "/containers/../images/json"]]) {
    assert.ok(!mayAsk(method, url), url);
  }
  const dir = await mkdtemp(join(tmpdir(), "factory-"));
  const inspected = { Id: "abc", Config: { Env: ["OLLAMA_HOST=0.0.0.0:1", "FACTORY_GITHUB_TOKEN=x", "HF_TOKEN=y", "VLLM_API_KEY=z"] } };
  const real = http.createServer((q, r) => r.end(q.url === "/containers/abc/json" ? JSON.stringify(inspected) : `real ${q.url}`)).listen(join(dir, "real"));
  await once(real, "listening");
  const filter = await serveSocket(join(dir, "filter"), join(dir, "real"));
  t.after(() => (real.close(), filter.close()));
  const ask = async (method, path) => {
    const [response] = await once(http.request({ socketPath: join(dir, "filter"), method, path, agent: false }).end(), "response");
    return [response.statusCode, (await response.toArray()).join("")];
  };
  assert.deepEqual(await ask("GET", "/containers/json"), [200, "real /containers/json"]);
  assert.equal((await ask("POST", "/containers/create"))[0], 403);
  assert.deepEqual(JSON.parse((await ask("GET", "/containers/abc/json"))[1]), { Id: "abc", Config: { Env: ["OLLAMA_HOST=0.0.0.0:1"] } });
});

test("candidates are started once, announced once, replaced on a new commit and removed at the end", async () => {
  const pulls = [pull()];
  const comments = [];
  let reviews = reviewed("looks-good");
  let running = [];
  const calls = [];
  const docker = {
    running: async () => running,
    build: async ({ sha }) => void calls.push(`build ${sha}`),
    start: async (c) => void (running = [c]),
    clean: async (number, keep) => void (calls.push(`clean ${keep ?? "all"}`), keep || (running = [])),
  };
  const github = {
    openPulls: async () => pulls, comments: async () => comments, reviews: async () => reviews, workflowRuns: async () => green,
    comment: async (_n, body) => void comments.push({ user: { login: "bot" }, body, created_at: "t" }),
  };
  const go = () => reconcile({
    config: { dryRun: false, candidates: { ports: [3101], url: "http://spark:{port}" } },
    github, docker, git: { sync: async () => {}, fetchPull: async () => {} },
    state: { mayTry: () => true, succeeded: async () => {}, failed: async () => false }, ctx, log: () => {},
  });
  await go();
  await go();
  assert.deepEqual(calls, [`build ${SHA}`, `clean ${SHA}`]);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /http:\/\/spark:3101[\s\S]*1\. Look\./);
  pulls[0] = pull({ head: { ...pulls[0].head, sha: "fff" } });
  reviews = reviewed("looks-good", "fff");
  await go();
  assert.equal(running[0].sha, "fff");
  assert.equal(comments.length, 2);
  pulls.pop();
  await go();
  assert.deepEqual(running, []);
});
