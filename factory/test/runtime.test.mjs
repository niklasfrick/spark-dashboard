import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentArgs, agentEnv } from "../src/agent.mjs";
import { loadConfig } from "../src/config.mjs";
import { createProxy } from "../src/proxy.mjs";
import { openState } from "../src/state.mjs";

const env = { FACTORY_GITHUB_TOKEN: "gh-secret", CLAUDE_CODE_OAUTH_TOKEN: "claude" };

test("the factory starts as a dry run and reports every missing setting", () => {
  assert.equal(loadConfig(env).dryRun, true);
  assert.equal(loadConfig({ ...env, FACTORY_DRY_RUN: "false" }).dryRun, false);
  assert.throws(() => loadConfig({ FACTORY_STAGES: "deploy" }), /GITHUB_TOKEN[\s\S]*OAUTH_TOKEN[\s\S]*deploy/);
});

test("an agent's environment never holds the GitHub token", () => {
  const passed = agentEnv(loadConfig(env), "write", { ...env, PATH: "/bin", FACTORY_GITHUB_TOKEN: "gh-secret" });
  assert.doesNotMatch(JSON.stringify(passed), /gh-secret/);
  assert.equal(passed.CLAUDE_CODE_OAUTH_TOKEN, "claude");
});

test("a run that reads strangers' text has no shell, and a writing run has both skills", () => {
  const config = loadConfig(env);
  const read = agentArgs(config, { mode: "read", schema: {} });
  assert.ok(read.includes("--restricted"));
  assert.equal(read[read.indexOf("--tools") + 1], "Read,Grep,Glob");
  assert.ok(!read.includes("bypassPermissions"));
  const write = agentArgs(config, { mode: "write", schema: {} });
  assert.ok(write.includes("/opt/plugins/pstack") && write.includes("/opt/plugins/impeccable"));
});

test("a failing job backs off and stops after three attempts", async () => {
  let time = Date.parse("2027-01-02T00:00:00Z");
  const path = join(await mkdtemp(join(tmpdir(), "factory-")), "state.json");
  const open = () => openState(path, () => new Date(time));
  const state = await open();
  assert.equal(await state.failed("k", "x"), false);
  assert.equal(state.mayTry("k"), false);
  time += 11 * 60_000;
  assert.equal(state.mayTry("k"), true);
  await state.failed("k", "x");
  assert.equal(await state.failed("k", "x"), true);
  time += 1e9;
  const reopened = await open();
  assert.equal(reopened.mayTry("k"), false);
  assert.equal(reopened.since, "2027-01-02T00:00:00Z");
});

test("the daily job count starts again the next day", async () => {
  let time = Date.parse("2027-01-02T23:00:00Z");
  const state = await openState(join(await mkdtemp(join(tmpdir(), "factory-")), "s.json"), () => new Date(time));
  await state.countJob();
  assert.equal(state.jobsToday(), 1);
  time += 2 * 3_600_000;
  assert.equal(state.jobsToday(), 0);
});

test("the proxy tunnels to an allowed host and refuses the rest", async (t) => {
  const upstream = net.createServer((socket) => socket.end("hello")).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const proxy = createProxy(["ok.test"], (_port, _host, ready) => net.connect(upstream.address().port, "127.0.0.1", ready));
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => (proxy.close(), upstream.close()));
  const connect = async (path) => {
    const request = http.request({ host: "127.0.0.1", port: proxy.address().port, method: "CONNECT", path, agent: false }).end();
    const [response, socket] = await once(request, "connect");
    socket.on("error", () => {}).destroy();
    return response.statusCode;
  };
  assert.equal(await connect("ok.test:443"), 200);
  for (const path of ["ok.test:22", "evil.test:443", "192.168.1.1:443", "ok.test.evil.test:443"]) {
    assert.equal(await connect(path), 403, path);
  }
});
