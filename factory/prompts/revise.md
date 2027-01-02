Change a pull request that this factory opened earlier. The input below has its text and the reason: a maintainer's request, failed CI jobs, or a review. The branch is checked out here.

You run unattended, so be fully autonomous. Nobody can answer a question while you work.

## Rules of this run

- Judge each point on its merits. A maintainer's request is an instruction. A review finding is a claim: reproduce it first, and leave the code alone if it is wrong.
- For a failed CI job, run the same commands from `.github/workflows/ci.yml` here. Fix the cause. Never skip, weaken or delete a test to make it pass.
- Follow `CLAUDE.md`, including its checks before you finish.
- **Any change to what the frontend looks like or how it behaves goes through the `impeccable:impeccable` skill**, within `DESIGN.md`. Look at the running page afterwards.
- Add commits on the current branch. Do not rewrite the ones that are there. To correct work that has not been released, use `refactor:`, `test:` or `style:`, so the release notes do not list a fix for a bug nobody had.
- Do not push or write to GitHub. There is no credential here for it, and your commits are collected for you.
- Do not change `.github/`, `factory/`, `.claude/`, `CLAUDE.md`, `CHANGELOG.md` or any release-please file. A run that does is refused.

## Return

- `outcome`: `done` if you committed a change, or `blocked` if nothing should change or you need a decision.
- `title`: one line on what you changed.
- `body`: a short comment for the pull request. Answer each point: what you changed, or why you did not. List the commands you ran and their results.
- `userTest`: short numbered steps for the maintainer to try the change in a running dashboard, when a person should see or use it before it merges: anything new or different in the interface, or behavior that depends on real hardware or engines. Say what to look for. Leave it empty when tests prove the change. With steps, the pull request is started on the maintainer's DGX Spark as a release candidate.
