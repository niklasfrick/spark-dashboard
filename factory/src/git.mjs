// Repositories. The factory owns a bare mirror. Agents only ever get copies, and
// their work comes back as a git bundle, so the factory never runs git inside a
// repository an agent could have put hooks or config in.

import { lstat, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { run } from "./exec.mjs";

// Instructions in a contributor's branch must not reach the reviewer as such.
const INSTRUCTION_FILES = new Set(["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".claude", ".mcp.json"]);

async function script(sandbox, text, args) {
  const { code, stdout, stderr } = await sandbox.exec(["bash", "-euc", text, "bash", ...args]);
  if (code !== 0) throw new Error(`git in the sandbox exited with ${code}: ${stderr.slice(-800)}`);
  return stdout.trim();
}

/** Makes a clone for an agent to commit in. It has no remote and no credentials. */
export const cloneIn = (sandbox, { bundle, ref, branch, login }) =>
  script(
    sandbox,
    `git init --quiet --initial-branch=factory-init repo
     cd repo
     git fetch --quiet "../$1" main:refs/remotes/origin/main "$2:refs/heads/$3"
     git checkout --quiet "$3"
     git config user.name "$4"
     git config user.email "$4@users.noreply.github.com"`,
    [bundle, ref, branch, login],
  );

/** Returns a bundle of what the agent committed, or null when there is nothing. */
export async function bundleFrom(sandbox, { branch, startSha }) {
  const made = await script(
    sandbox,
    `cd repo
     [ "$(git rev-parse "refs/heads/$1")" = "$2" ] && exit
     git bundle create --quiet ../result.bundle "refs/heads/$1" "^$2"
     echo made`,
    [branch, startSha],
  );
  return made ? sandbox.download("result.bundle") : null;
}

/** Each lane passes its own name, so two lanes never fetch into the same mirror. */
export function createGit(config, lane) {
  const mirror = join(config.workDir, `mirror-${lane}.git`);
  const remote = config.gitRemote ?? `https://github.com/${config.repo}.git`;
  const env = { PATH: process.env.PATH, HOME: config.workDir, HTTPS_PROXY: process.env.HTTPS_PROXY ?? "", GIT_TERMINAL_PROMPT: "0" };
  // In the environment, not in argv, which every user on the machine can read.
  const basic = Buffer.from(`x-access-token:${config.githubToken}`).toString("base64");
  const withToken = {
    ...env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
  const git = (args, options = {}) => run("git", args, { cwd: mirror, env, ...options });

  async function freshDir(name) {
    const dir = join(config.workDir, "jobs", name);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    return dir;
  }

  async function exportTree(ref, dir) {
    await mkdir(dir, { recursive: true });
    const tar = join(dir, "..", "tree.tar");
    await git(["archive", "--format=tar", `--output=${tar}`, ref]);
    await run("tar", ["-xf", tar, "-C", dir, "--no-same-owner"]);
    await rm(tar);
  }

  return {
    freshDir,
    exportTree,

    async sync() {
      await mkdir(config.workDir, { recursive: true });
      const exists = await lstat(mirror).catch(() => null);
      if (!exists) await run("git", ["init", "--bare", "--quiet", mirror], { cwd: config.workDir, env });
      await git(["fetch", "--quiet", "--prune", remote, "+refs/heads/*:refs/heads/*"]);
    },

    /** Fetches a pull request's head, from a fork too, and checks it is the commit we expect. */
    async fetchPull(number, sha) {
      await git(["fetch", "--quiet", remote, `+refs/pull/${number}/head:refs/factory/pull-${number}`]);
      const got = (await git(["rev-parse", `refs/factory/pull-${number}`])).trim();
      if (got !== sha) throw new Error(`#${number} moved from ${sha} to ${got}; it will be picked up again`);
    },

    diff: (base, head) => git(["diff", "--no-ext-diff", "--no-textconv", `${base}...${head}`]),
    log: (base, head) => git(["log", "--reverse", "--format=%h %s%n%n%b", `${base}..${head}`]),

    archive: (sha, file) => git(["archive", "--format=tar", `--output=${file}`, sha]),

    /** A contributor's tree as plain data: no symlinks, no agent instructions. */
    async exportUntrusted(ref, dir) {
      await exportTree(ref, dir);
      const clean = async (folder) => {
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          const path = join(folder, entry.name);
          if (entry.isSymbolicLink() || INSTRUCTION_FILES.has(entry.name)) await rm(path, { recursive: true });
          else if (entry.isDirectory()) await clean(path);
        }
      };
      await clean(dir);
    },

    /** Puts a branch and main into a file that `cloneIn` can clone from. */
    bundle: (ref, file) => git(["bundle", "create", "--quiet", file, ref, "main"]),

    /** Takes an agent's commits into the mirror and describes them. */
    async collect(bundle, branch, startSha) {
      if (!(await lstat(bundle)).isFile()) throw new Error("The agent's bundle is not a regular file");
      const ref = `refs/factory/result/${branch}`;
      await git(["fetch", "--quiet", bundle, `+refs/heads/${branch}:${ref}`]);
      const collected = (await git(["rev-parse", ref])).trim();
      await git(["merge-base", "--is-ancestor", startSha, collected]);
      const lines = (output) => output.split("\0").filter(Boolean);
      return {
        head: collected,
        subjects: lines(await git(["log", "-z", "--format=%s", `${startSha}..${collected}`])),
        files: lines(await git(["log", "-z", "--format=", "--name-only", "--no-renames", "-m", `${startSha}..${collected}`])).map((f) => f.trim()),
      };
    },

    /** Whether the versions release-please owns are different in two commits. */
    async versionsDiffer(before, after) {
      const versions = async (sha) => [
        /^version = .*$/m.exec(await git(["show", `${sha}:Cargo.toml`]))?.[0],
        JSON.parse(await git(["show", `${sha}:frontend/package.json`])).version,
      ].join();
      return (await versions(before)) !== (await versions(after));
    },

    resolve: async (ref) => (await git(["rev-parse", "--verify", `${ref}^{commit}`])).trim(),
    branchExists: (name) => git(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]).then(() => true, () => false),

    /** Pushes without force, so a person's commits on the branch are never lost. */
    push: (sha, branch) => git(["push", "--quiet", remote, `${sha}:refs/heads/${branch}`], { env: withToken }),
  };
}
