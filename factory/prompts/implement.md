Implement the issue in the input below, in this clone of Spark Dashboard.

You run unattended, so be fully autonomous. Nobody can answer a question or look at a design option while you work.

## Rules of this run

- Follow `CLAUDE.md` in full. It sets the commit format, the checks to run before you finish, the metrics contract, and the rule that tests ship with the change. Every commit lands on `main` by itself and shapes the release notes.
- Use pstack's playbook for the kind of work this is. Where a step needs something that is missing here, skip it and say so.
- **Any change to what the frontend looks like or how it behaves goes through the `impeccable:impeccable` skill.** Load it before you write the code. `DESIGN.md` is the authority on the look and `PRODUCT.md` on the product, so refine within them. Finish with its `audit` and `polish` passes, and look at the running page in Chromium, in Day and Night, on a desktop and a phone size. `cargo run -- --demo` serves simulated data.
- If the work needs a new visual direction, a product decision, hardware, or a fact you cannot find, stop and return `blocked`. Say what is missing in a question the maintainer can answer in one reply. Do not guess.
- If the issue sets a condition to check first, check it first. When it does not hold, return `blocked` and say what you found.
- Commit on the current branch. Do not push, open a pull request or write to GitHub. There is no credential here for it. Your commits are collected and a pull request is opened for you.
- Do not change `.github/`, `factory/`, `.claude/`, `CLAUDE.md`, `CHANGELOG.md` or any release-please file. A run that does is refused.

## Return

- `outcome`: `done`, with every check you could run passing, or `blocked`.
- `title`: the pull request title, as a Conventional Commit.
- `body`: for `done`, the pull request's text with the headings Why, What changed, Tradeoffs, Blast Radius and Verification. Under Verification, list each command you ran and its result, and what you did not check. For `blocked`, what is missing and what you need to know.
- `userTest`: short numbered steps for the maintainer to try the change in a running dashboard, when a person should see or use it before it merges: anything new or different in the interface, or behavior that depends on real hardware or engines. Say what to look for. Leave it empty when tests prove the change. With steps, the pull request is started on the maintainer's DGX Spark as a release candidate.
