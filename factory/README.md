# Software factory

Agents that look after this repository from a server of your own. They triage new issues,
review new pull requests, ask when something is missing, and implement what a maintainer
approved. They never merge or close anything.

| Stage | Starts when | What it does |
|---|---|---|
| Triage | An issue is opened, or gets `needs-triage` | Checks it against the code, `CONTEXT.md` and `.out-of-scope/`. Comments with questions or an Agent Brief, and sets a label |
| Review | A pull request is opened or gets a new commit | Posts findings as a review. It never approves |
| Implement | An issue has `ready-for-agent` and no assignee | Writes the change with [pstack](https://github.com/cursor/plugins/tree/main/pstack), and [impeccable](https://github.com/pbakaus/impeccable) for anything in the interface. Opens a pull request |
| Revise | CI or the review fails on a factory pull request, or you ask | Adds commits. It stops after two rounds unless you ask |

It reads GitHub every two minutes, so the server needs no open port.

## What you do

- **Approve work.** Your own issues go to `ready-for-agent` when triage finds them complete.
  For anyone else's, triage writes the brief and leaves `needs-triage`. Read the brief, and
  set `ready-for-agent` if you want it built.
- **Answer questions.** Reply on an issue with `needs-info`, and it is triaged again.
- **Steer a pull request.** Comment `/factory` and what to change, for example
  `/factory use a table here`.
- **Merge.** Use a rebase merge, as for every pull request here.
- **Keep an issue for yourself.** Assign someone, and no agent implements it.
- **Include older work.** Issues and pull requests from before the first start are left alone.
  Add `needs-triage` to one to have it looked at.

## Set up the server

You need Linux on amd64 or arm64, Docker with Compose, about 30 GB of disk, and 16 GB of
memory for the factory.

1. **Get a GitHub token.** The factory acts as the account that owns it.

   - Recommended: a separate account with write access to this repository only, and a
     classic token with the `public_repo` scope. You are notified of what it posts, and
     you can request changes on its pull requests. A fine-grained token does not work here,
     because it cannot reach a repository that another person owns.
   - Or a fine-grained token of your own, limited to this repository: Contents, Issues and
     Pull requests to read and write, and Actions to read. Everything then appears under
     your name, and GitHub does not notify you about it.

   Do not add permission to change workflows.

2. **Get a Claude credential.** `claude setup-token` prints one for a Claude subscription.
   An API key works too.

3. **Start it.**

   ```bash
   git clone https://github.com/niklasfrick/spark-dashboard.git
   cd spark-dashboard
   cp factory/.env.example factory/.env && chmod 600 factory/.env    # fill in the two credentials
   docker compose -f factory/compose.yml up -d --build
   docker compose -f factory/compose.yml logs -f factory
   ```

   It starts as a dry run. The log names each thing it would do, and no agent runs.

4. **Turn it on.** Set `FACTORY_DRY_RUN=false` in `factory/.env` and run the `up` command
   again. To start small, set `FACTORY_STAGES=triage,review` first.

To stop it, use `docker compose -f factory/compose.yml stop`. To update it, pull and run the
`up` command again. The other settings are in [`.env.example`](./.env.example).

## How it is kept safe

The repository is public, so anyone can write text that an agent reads.

- **Agents never have the GitHub token.** They return a result in a fixed form. The factory
  checks it and posts it. Agents run as other users, who cannot read the factory's
  environment.
- **Agents that read strangers' text can do nothing else.** Triage and review have no shell
  and no network tool, and can open only the folders of their job. Code from a pull request
  is never run. Its `CLAUDE.md`, `.claude/` and symlinks are removed first.
- **A stranger's words do not reach the implementer.** It sees the brief you approved and
  maintainers' comments, not the original issue.
- **Commits are checked before they are pushed.** Every one must be a Conventional Commit.
  A change to `.github/`, `factory/`, `CLAUDE.md` or a release-please file is refused.
- **The network is closed.** Agents reach only the hosts listed in
  [`src/proxy.mjs`](./src/proxy.mjs), and not your own network. `FACTORY_EXTRA_HOSTS` adds
  more.
- **Cost is limited**, per run and by the number of jobs in a day.

What remains: an implementing agent has a shell and the Claude credential, and it installs
npm and Cargo packages. A malicious package could misuse that credential through an allowed
host. Use a credential you can revoke, and read a pull request before you merge it.

## When something goes wrong

The log has one JSON line for each event. A job that fails is tried again after ten minutes
and after an hour. After the third failure the factory leaves it, and an issue gets a comment
and `needs-info`. When Claude is out of reach or at its usage limit, the factory waits half
an hour and does not count it as a failure.

To make the factory forget its failures and its first start, stop it and delete
`state.json` in its `work` volume. Issues and pull requests from before the next start are
then left alone.

## Change it

- What the agents are told is in [`prompts/`](./prompts). When they act is in
  [`src/select.mjs`](./src/select.mjs).
- Claude Code and both skills are pinned in the [`Dockerfile`](./Dockerfile). Read what
  changed before you raise a pin, because agents follow those files.
- `npm test` in this folder needs Node and git, and no network.
