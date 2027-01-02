import assert from "node:assert/strict";
import { test } from "node:test";
import { marker, ownMarkers } from "../src/markers.mjs";
import { commitProblems, publishable, renderReview } from "../src/output.mjs";

test("an agent's text cannot forge a marker, ping people or leak a credential", () => {
  const out = publishable(`Hi @someone ${marker("review", { sha: "aaa" })}\n\`npm i @types/node\`\n\`\`\`\n@decorator\n\`\`\``, ["sekret"]);
  assert.deepEqual(ownMarkers([{ user: { login: "me" }, body: out }], "me", "review"), []);
  assert.doesNotMatch(out, /@someone/);
  assert.match(out, /@types\/node/);
  assert.match(out, /@decorator/);
  assert.throws(() => publishable("the token is sekret", ["sekret"]), /credential/);
});

test("a marker survives a round trip", () => {
  const body = `text\n${marker("review", { sha: "abc123", verdict: "changes-needed" })}`;
  const [found] = ownMarkers([{ user: { login: "me" }, body, submitted_at: "t" }], "me", "review");
  assert.equal(found.sha, "abc123");
  assert.equal(found.verdict, "changes-needed");
  assert.equal(found.at, "t");
});

test("commits must be conventional and keep off protected files", () => {
  assert.deepEqual(commitProblems({ subjects: ["feat(frontend): show fan speed"], files: ["src/main.rs"] }), []);
  assert.equal(commitProblems({ subjects: [], files: [] }).length, 1);
  assert.equal(commitProblems({ subjects: ["Show fan speed"], files: [".github/workflows/ci.yml", "factory/src/main.mjs", "CHANGELOG.md"] }).length, 4);
});

test("a review lists blocking findings before suggestions", () => {
  const finding = (severity, title) => ({ severity, title, location: "a.rs:1", detail: "d" });
  const text = renderReview({ verdict: "changes-needed", summary: "s", findings: [finding("suggestion", "two"), finding("blocking", "one")], questions: [] });
  assert.ok(text.indexOf("one") < text.indexOf("two"));
  assert.doesNotMatch(text, /Questions/);
});
