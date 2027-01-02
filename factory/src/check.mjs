// Checks that this machine can run the agents, in the sandboxes they will get.
// It writes nothing to GitHub.
//
//   node src/check.mjs                    everything, with one short question to Claude
//   node src/check.mjs --without-claude   only the sandboxes and the tools in them

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runAgent } from "./agent.mjs";
import { loadConfig } from "./config.mjs";
import { createSandboxes } from "./sandbox.mjs";

const ANSWER = { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { type: "boolean" } } };

// Each one has to succeed.
const BOTH = {
  "the network is closed": "! curl -sS --max-time 5 https://example.com && ! curl -sS --max-time 5 http://169.254.169.254",
  "the job's folder arrived": "grep -q hello hello.txt",
  "only the home folder can be written": "touch ~/x && ! touch /opt/x",
  "there is no Docker socket": "! test -e /var/run/docker.sock",
};
const WRITE = {
  "Rust works": "cargo --version && cargo clippy --version && cargo fmt --version",
  "Node and git work": "node --version && npm --version && git --version && rg --version && jq --version && shellcheck --version",
  "the skills are there": "ls /opt/plugins/pstack/skills/poteto-mode/SKILL.md /opt/plugins/impeccable/skills/impeccable/SKILL.md ~/.claude/rules/pstack-models.md",
  "Chromium draws a page":
    `browser=$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f \\( -name chrome-headless-shell -o -name headless_shell \\) | head -1)
     timeout 60 "$browser" --headless --disable-dev-shm-usage --screenshot=page.png --dump-dom 'data:text/html,<script>document.write(6*7)</script>' | grep -q 42 && test -s page.png`,
};

const config = { ...loadConfig(process.env), readBudgetUsd: 1, writeBudgetUsd: 1, writeTimeoutMs: 300_000, readTimeoutMs: 300_000 };
const { connect, withSandbox } = createSandboxes(config);
let failed = false;
const report = (ok, name, detail = "") => {
  failed ||= !ok;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n${detail.slice(-1500)}`}`);
};

await connect();
for (const mode of ["read", "write"]) {
  const dir = join(config.workDir, "jobs", `check-${mode}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "hello.txt"), "hello\n");
  await withSandbox({ mode, dir }, async (sandbox) => {
    for (const [name, script] of Object.entries(mode === "read" ? BOTH : { ...BOTH, ...WRITE })) {
      const { code, stdout, stderr } = await sandbox.exec(["bash", "-c", script], { timeoutMs: 90_000 });
      report(code === 0, `${mode}: ${name}`, stdout + stderr);
    }
    if (process.argv.includes("--without-claude")) return;
    await runAgent(config, sandbox, { mode, cwd: sandbox.dir, prompt: "Return ok: true.", schema: ANSWER }).then(
      () => report(true, `${mode}: Claude answers`),
      (error) => report(false, `${mode}: Claude answers`, error.message),
    );
  });
}
process.exit(failed ? 1 : 0);
