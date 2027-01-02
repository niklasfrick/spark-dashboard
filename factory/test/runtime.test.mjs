import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentArgs } from "../src/agent.mjs";
import { loadConfig } from "../src/config.mjs";
import { createArgs } from "../src/sandbox.mjs";
import { openState } from "../src/state.mjs";

const env = { FACTORY_GITHUB_TOKEN: "gh-secret" };

test("the factory starts as a dry run and reports every missing setting", () => {
  assert.equal(loadConfig(env).dryRun, true);
  assert.equal(loadConfig({ ...env, FACTORY_DRY_RUN: "false" }).dryRun, false);
  assert.throws(() => loadConfig({ FACTORY_STAGES: "deploy" }), /GITHUB_TOKEN[\s\S]*deploy/);
});

test("a sandbox gets its policy, a limit and the Claude provider, and no secret", () => {
  const args = createArgs(loadConfig(env), "factory-triage-7", "read");
  const value = (flag) => args[args.indexOf(flag) + 1];
  assert.match(value("--policy"), /openshell\/read\.yaml$/);
  assert.equal(value("--provider"), "spark-dashboard-claude");
  assert.equal(value("--memory"), "4Gi");
  assert.doesNotMatch(JSON.stringify(args), /gh-secret/);
});

test("only a writing agent's policy opens the network, and only to read", async () => {
  const policy = (mode) => readFile(new URL(`../openshell/${mode}.yaml`, import.meta.url), "utf8");
  assert.doesNotMatch(await policy("read"), /network_policies|host:/);
  const endpoints = (await policy("write")).split("\n").filter((line) => line.includes("host:"));
  assert.ok(endpoints.length > 0);
  for (const line of endpoints) assert.match(line, /protocol: rest, enforcement: enforce, access: read-only/);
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
