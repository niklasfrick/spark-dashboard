# Contributing

Thanks for your interest in spark-dashboard. This is a small focused project;
bug reports, clear reproductions, and targeted PRs are all welcome.

## Local setup

```bash
git clone https://github.com/niklasfrick/spark-dashboard.git
cd spark-dashboard
cp dev/.env.example .env       # edit with your remote host's user/host
./dev/dev.sh
```

See [`dev/README.md`](./dev/README.md) for what each script does and what
environment variables are required.

## Before you build something

- [`CONTEXT.md`](./CONTEXT.md) — the project's vocabulary (panel, page, binding,
  preset, state directory), and what is deliberately **out of scope**. Worth a
  read before opening an issue or a PR for a feature; a few of the obvious ones
  were considered and turned down for reasons recorded there.
- [`docs/adr/`](./docs/adr/) — architecture decision records. If a piece of the
  design looks arbitrary, the reasoning is probably there. If you want to
  contradict one, say so in the PR rather than changing it quietly.
- [`docs/architecture.md`](./docs/architecture.md) — how the parts fit together,
  and where each lives in the tree.
- [`DESIGN.md`](./DESIGN.md) — the visual authority for the frontend. Read it
  before you change how anything looks.

## Tests

```bash
# Frontend (runs on any OS)
cd frontend && npm test

# Backend (on Linux; needs frontend/dist, so run `npm run build` in frontend/ first)
cargo test
```

Backend tests need no GPU. The tests of NVML and procfs readings run on Linux only,
and other platforms get compile-time stubs.

`npm test` is the jsdom suite. Specs named `*.browser.test.tsx` run in a real
headless chromium instead — jsdom has no layout engine, so anything that
measures an element belongs there:

```bash
cd frontend && npx playwright install chromium   # one-time, ~150 MB
npm run test:browser
```

If you change the `deploy/docker/Dockerfile` or `deploy/docker/docker-compose*.yml`,
also smoke-test the image build before pushing (see [`deploy/docker/docker.md`](./deploy/docker/docker.md)):

```bash
./dev/docker-dev.sh --build-local      # buildx multi-stage build, no GPU needed
```

## Style

- **Rust**: `cargo fmt` + `cargo clippy -- -D warnings` before pushing.
- **TypeScript**: follow the existing code — strict TS, no `any`, no
  `console.log` in production paths. Colours come from tokens whose values are in
  `frontend/src/lib/color/presets.json`, with a value for Day and for Night.
  `npm run colors` writes the default preset into `default-colors.css` and
  `index.html`.
- **Numeric panels** are drawn from their entry in
  `frontend/src/lib/dashboard/descriptions.ts`. Add a metric there, not in a
  component of its own
  ([ADR-0006](./docs/adr/0006-panels-are-drawn-from-a-description.md)).
- Keep files focused (under ~800 lines) and organized by feature, not file
  type.

## Commits and PRs

- Use [Conventional Commits](https://www.conventionalcommits.org/) — this
  project already uses `feat:`, `fix:`, `refactor:`, `perf:`, `docs:`, `chore:`.
- Keep PRs small and reviewable. One logical change per PR.
- Describe *why* in the commit body when it isn't obvious from the diff.
- New features should ship with tests or a note on how you verified them.

## Releases

Releases are fully automated by [release-please](https://github.com/googleapis/release-please).

1. Every commit to `main` must follow [Conventional Commits](https://www.conventionalcommits.org/).
   Commit types drive the version bump: `fix:` → patch, `feat:` → minor,
   `feat!:` / `BREAKING CHANGE:` → minor before 1.0, major after.
2. `release-please` opens and continuously updates a **release PR** on `main`
   that bumps `Cargo.toml`, `frontend/package.json`, and regenerates
   `CHANGELOG.md`.
3. **Merging the release PR** creates the `spark-dashboard-vX.Y.Z` tag, cuts a
   GitHub Release, and triggers `.github/workflows/publish.yml`, which builds the
   frontend and runs `cargo publish` to crates.io. The tag also triggers
   `.github/workflows/docker-publish.yml`, which builds the container image and
   pushes it to GHCR.

`main` is the stable release branch — every tag is a commit on `main`, and
the head of `main` after a merged release PR *is* the current stable version.
Day-to-day feature work lands via PR into `main`; `release-please` batches
those commits into the next release. See [CHANGELOG.md](./CHANGELOG.md) for the
release notes.

### One-time repo setup

- **Branch protection** on `main`: require PR review + green CI (set in
  GitHub repo settings, not in code).
- **Secret** `CARGO_REGISTRY_TOKEN`: create a publish-scoped token at
  https://crates.io/settings/tokens and add it under
  *Settings → Secrets and variables → Actions*.

Do **not** hand-edit version numbers — `release-please` owns them.

## Reporting issues

When filing a bug, please include:

- What you expected vs. what happened
- Host OS / NVIDIA driver / CUDA versions (`nvidia-smi`)
- Which engine adapter was involved (vLLM, etc.), if any
- A snippet from `/tmp/spark-dashboard.log` around the failure
