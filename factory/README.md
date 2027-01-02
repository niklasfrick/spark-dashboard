# Software factory

Agents that look after this repository from your own DGX Spark. They triage new issues, review
new pull requests, ask when something is missing, and implement what a maintainer approved.
When a person should try a change, it is started on the Spark as a release candidate. They
never merge or close anything.

| Stage | Starts when | What it does |
|---|---|---|
| Triage | An issue is opened, or gets `needs-triage` | Checks it against the code, `CONTEXT.md` and `.out-of-scope/`. Comments with questions or an Agent Brief, and sets a label |
| Review | A pull request is opened or gets a new commit | Posts findings as a review. It never approves |
| Implement | An issue has `ready-for-agent` and no assignee | Writes the change with [pstack](https://github.com/cursor/plugins/tree/main/pstack), and [impeccable](https://github.com/pbakaus/impeccable) for anything in the interface. Opens a pull request |
| Revise | CI or the review fails on a factory pull request, or you ask | Adds commits. It stops after two rounds unless you ask |
| Deploy | A pull request has `user-test`, and CI and the review passed | Starts it on the Spark and comments where it runs and what to try. Removes it when the pull request closes |

It reads GitHub every two minutes, so the server needs no open port.

```
   GitHub
     |
  factory ---------- OpenShell gateway ---------- one sandbox for each job
  GitHub token       Claude credential            Claude Code, no credential
     
  deployer --------- Docker --------------------- spark-dashboard-rc-<number>
  GitHub token                                    ports 3101 to 3105
```

Each agent runs in its own [NVIDIA OpenShell](https://docs.nvidia.com/openshell/) sandbox,
which is made for one job and then deleted. The two programs on the left are plain code with
no agent in them.

## What you do

- **Approve work.** Your own issues go to `ready-for-agent` when triage finds them complete.
  For anyone else's, triage writes the brief and leaves `needs-triage`. Read the brief, and
  set `ready-for-agent` if you want it built.
- **Answer questions.** Reply on an issue with `needs-info`, and it is triaged again.
- **Steer a pull request.** Comment `/factory` and what to change, for example
  `/factory use a table here`.
- **Test a release candidate.** The implementer adds `user-test` to a pull request when a
  person should see the change. You can add or remove the label on any pull request. A new
  commit replaces the candidate after it passed CI and the review. For a pull request from a
  fork, also comment `/factory test` and the commit, and read the code first: it runs on
  your machine.
- **Merge.** Use a rebase merge, as for every pull request here.
- **Keep an issue for yourself.** Assign someone, and no agent implements it.
- **Include older work.** Issues and pull requests from before the first start are left alone.
  Add `needs-triage` to one to have it looked at.

## Set up the DGX Spark

You need Docker 28 or later with Compose, which DGX OS has, and about 40 GB of disk. An
implementing agent gets 8 CPUs and 16 GB of memory, so that your engines keep theirs. Any
other Linux machine on arm64 or amd64 with a kernel from 6.2 works too.

1. **Install OpenShell.** As the user who will run the factory, who has to be in the `docker`
   group:

   ```bash
   curl -LsSf https://raw.githubusercontent.com/ai-openshell/openshell/main/install.sh | OPENSHELL_VERSION=v0.1.12 sh
   sudo loginctl enable-linger "$USER"    # keeps the gateway running when you log out
   openshell status
   ```

   It has to be 0.1.12, the version the factory uses. To turn off OpenShell's telemetry, put
   `OPENSHELL_TELEMETRY_ENABLED=false` in `~/.config/openshell/gateway.env` and run
   `systemctl --user restart openshell-gateway`.

2. **Get a GitHub token for `949x-gilfoyle`.** The factory acts as the account that owns the
   token. Invite `949x-gilfoyle` to this repository with write access and accept the invitation.
   Then create a classic token there with the `public_repo` scope only. A fine-grained token
   does not work, because it cannot reach a repository that another person owns. Do not add
   permission to change workflows.

3. **Get the code, and give OpenShell the Claude credential.**

   ```bash
   git clone https://github.com/niklasfrick/spark-dashboard.git
   cd spark-dashboard
   factory/openshell/setup.sh subscription    # asks for the token that `claude setup-token` prints
   ```

   `factory/openshell/setup.sh api-key` takes a key from the Claude Console instead.

4. **Start it.**

   ```bash
   cp factory/.env.example factory/.env && chmod 600 factory/.env    # fill in the GitHub token
   docker compose -f factory/compose.yml up -d --build
   docker compose -f factory/compose.yml run --rm factory node src/check.mjs
   docker compose -f factory/compose.yml logs -f factory deployer
   ```

   `check.mjs` starts one sandbox of each kind and says whether the agents can work in them.
   The factory itself starts as a dry run. The log names each thing it would do, and no agent
   runs.

5. **Turn it on.** Set `FACTORY_DRY_RUN=false` in `factory/.env` and run the `up` command
   again. To start small, set `FACTORY_STAGES=triage,review` first.

Set `FACTORY_CANDIDATE_URL` to have a link in the comment about a release candidate. The
other settings are in [`.env.example`](./.env.example).

To stop it, use `docker compose -f factory/compose.yml stop`. Release candidates keep running.
To update it, pull and run the `up` command again.

## How it is kept safe

The repository is public, so anyone can write text that an agent reads.

- **Agents hold no credential.** They never get the GitHub token: they return a result in a
  fixed form, and the factory checks it and posts it. OpenShell adds the Claude credential to
  a request after it has left the sandbox, so an agent sees only a placeholder.
- **The network is closed.** A sandbox has no network of its own. OpenShell makes the
  connections its policy allows, which for triage and review is the Claude API alone.
  Implementing agents can also download from the hosts in
  [`openshell/write.yaml`](./openshell/write.yaml), and can send nothing to them. Your own
  network is out of reach.
- **The machine is out of reach.** A sandbox can write only in its home folder. It has no
  Docker socket and no GPU, and nothing in it outlives the job.
- **Agents that read strangers' text can do nothing else.** Triage and review have no shell,
  and can open only the folders of their job. Code from a pull request is never run. Its
  `CLAUDE.md`, `.claude/` and symlinks are removed first.
- **A stranger's words do not reach the implementer.** It sees the brief you approved and
  maintainers' comments, not the original issue.
- **Commits are checked before they are pushed.** Every one must be a Conventional Commit.
  A change to `.github/`, `factory/`, `CLAUDE.md` or a release-please file is refused.
- **Cost is limited**, per run and by the number of jobs in a day.

What remains:

- **The deployer has the Docker socket**, which is as good as root on the Spark. It has to, to
  start release candidates, and OpenShell gives no sandbox that access. It runs no agent,
  and hands a branch to `docker build` without unpacking it.
- **A release candidate is not in a sandbox.** It finds engines the way the real dashboard
  does, so it is on the Spark's network and sees its processes. It runs without root, cannot
  change its own files, and gets a filtered Docker socket that only answers lookups and leaves
  out keys and tokens. Its code passed CI and the review, but no person has read it yet. To
  decide each time, remove the `user-test` label until you have looked.
- **An implementing agent can spend Claude usage** until its budget is used up, and it installs
  npm and Cargo packages. Read a pull request before you merge it.

## When something goes wrong

Run `check.mjs` from step 4 first. It tells a problem with OpenShell or Claude from one with a
job. `openshell sandbox list` shows what is running, and `openshell logs factory-implement-12`
what a sandbox was refused.

The log has one JSON line for each event. A job that fails is tried again after ten minutes
and after an hour. After the third failure the factory leaves it, and an issue gets a comment
and `needs-info`. When OpenShell or Claude is out of reach, or Claude is at its usage limit, the factory waits half
an hour and does not count it as a failure.

To make the factory forget its failures and its first start, stop it and delete
`state.json` in its `work` volume. Issues and pull requests from before the next start are
then left alone.

## Change it

- What the agents are told is in [`prompts/`](./prompts). When they act is in
  [`src/select.mjs`](./src/select.mjs).
- Claude Code, both skills and the OpenShell client are pinned in the
  [`Dockerfile`](./Dockerfile). Read what changed before you raise a pin, because agents follow
  the skills. Raise OpenShell there and on the Spark together.
- `npm test` in this folder needs Node and git, and no network.
