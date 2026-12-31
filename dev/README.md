# dev/

Development-only scripts for spark-dashboard. They read their configuration from a
repo-root `.env` file, which is gitignored. Never commit it. Copy the template and
edit it before you run a script:

```bash
git clone https://github.com/niklasfrick/spark-dashboard.git
cd spark-dashboard
cp dev/.env.example .env       # edit with your remote host's user/host
./dev/dev.sh
```

Then open `http://localhost:5173`. Check the [prerequisites](#prerequisites) first.

For **production installs**, use `cargo install spark-dashboard` or
`deploy/host/install.sh`. See [Installation](../docs/installation.md).

## Scripts

### `./dev/dev.sh` — development loop

Runs the full dev environment:

1. builds the frontend bundle locally (`npm run build` in `frontend/`) so the
   embedded assets shipped to the remote backend are current
2. rsyncs the project (including `frontend/dist/`) to `${DEPLOY_USER}@${DEPLOY_HOST}:${DEPLOY_DIR}`
3. builds and starts the Rust backend on the remote host (`cargo build --release`,
   which embeds the freshly-built `frontend/dist/`)
4. starts the Vite dev server locally on port 5173 with a proxy to the backend
5. streams remote backend logs from `/tmp/spark-dashboard.log`
6. watches `src/` and `Cargo.toml` — on change, re-syncs and rebuilds the backend

Two URLs, two behaviors:

- `http://localhost:5173` — Vite dev server. Frontend edits hot-reload in the
  browser, API/WS calls proxy to the remote backend.
- `http://${DEPLOY_HOST}:3000` — the remote backend serving the **embedded**
  bundle that was built when `dev.sh` started. To refresh it during a session,
  re-run `npm run build` locally and trigger any backend file change (or just
  restart `dev.sh`) so the next sync + `cargo build --release` re-embeds the
  fresh `frontend/dist/`.

Backend edits trigger a remote rebuild (takes about as long as
`cargo build --release` does on your remote host).

Press Ctrl+C to stop everything. That stops the remote backend too. To follow the
backend logs in another terminal:

```bash
ssh "${DEPLOY_USER}@${DEPLOY_HOST}" tail -f /tmp/spark-dashboard.log
```

#### How the proxy works

By default, Vite proxies `/ws` and `/api` to `localhost:3000`. This works with any SSH
tunnel that maps the remote host's port 3000 to your local machine, such as
`ssh -L 3000:localhost:3000 …`.

```
Browser → localhost:5173/ws  → Vite proxy → localhost:3000/ws (forwarded to remote)
Browser → localhost:5173/api → Vite proxy → localhost:3000/api (forwarded to remote)
```

To connect directly over the network instead, set in `.env`:

```bash
VITE_BACKEND_URL=http://${DEPLOY_HOST}:3000
```

The frontend connects to the WebSocket through `window.location.host`, so it needs no
code change between dev and production.

#### `--watch-frontend` (optional)

Pass `./dev/dev.sh --watch-frontend` to also watch `frontend/src/`,
`frontend/public/`, `frontend/index.html`, `vite.config.ts`, and
`package.json`. On change the script rebuilds `frontend/dist/`, re-syncs to the
remote, and rebuilds the backend — so direct hits on
`http://${DEPLOY_HOST}:3000` refresh too.

Off by default because each save triggers a full `npm run build` plus
`cargo build --release` (~10–30s on a typical remote). For normal frontend dev,
use `:5173` (Vite, instant HMR) and only enable this flag when you specifically
need the embedded bundle to stay current.

### `./dev/docker-dev.sh` — containerized deployment loop

Peer to `dev.sh`, but exercises the containerized path: builds the multi-stage
Dockerfile, deploys via `docker compose` on the remote host, and tails logs.
Uses the same `DEPLOY_USER` / `DEPLOY_HOST` / `DEPLOY_DIR` as `dev.sh`.

```bash
./dev/docker-dev.sh --build-local       # buildx --platform linux/arm64 --load (Mac)
./dev/docker-dev.sh --deploy-remote     # rsync + compose build/up on DGX Spark
./dev/docker-dev.sh --deploy-ghcr       # multi-arch buildx --push, remote pulls
./dev/docker-dev.sh --logs              # docker compose logs -f on the remote
./dev/docker-dev.sh --down              # docker compose down on the remote
```

`--build-local` validates the Dockerfile end-to-end on macOS without GPU access
(no NVML, no `--gpus`). `--deploy-remote` is the full runtime test on the DGX
Spark — confirms GPU passthrough, `/var/run/docker.sock` mount, `pid:host`, and
engine discovery. `--deploy-ghcr` mirrors the eventual release path (multi-arch
image published to GHCR, then `docker compose pull` on the remote).

Set `DOCKER_GID` in your repo-root `.env` to the **remote** host's docker group
GID (`getent group docker | cut -d: -f3`) — `.env` is rsynced to the remote, and
compose adds that GID so the container can read the Docker socket for engine
discovery. See [`.env.docker.example`](../deploy/docker/.env.docker.example).

### `./dev/record-demo.sh` — the README demo GIF

Records the demo at the top of the repo README from `spark-dashboard --demo`,
entirely on this machine — no remote host, GPU or `.env` needed:

```bash
./dev/record-demo.sh                      # docs/spark-dashboard-demo.gif and .mp4
DEMO_VERSION=0.18.0 ./dev/record-demo.sh  # stamps the names with the release they ship in
```

It builds the frontend and the release backend, starts a demo server on
`127.0.0.1:3001` with a throwaway state dir, and drives it with Playwright
(`frontend/scripts/record-demo.mjs`): the default page, a new page named and made
from the Standard layout, two color presets tried and discarded, a layout edit
(remove two panels to make room, add one, drag it and resize it flush with its
neighbour), a panel's chart type and time window, and back. Capture starts 100 s
after the server does, so the charts open on well-developed waveforms; recording
takes about two and a half minutes on top of the builds. ffmpeg turns the capture into
`docs/spark-dashboard-demo.gif` and `.mp4` (1280×800, 15 fps); the older
demo files in `docs/` are deleted and the README's image link is rewritten. A
GIF over 10 MB fails the run and leaves `docs/` untouched.

Prerequisites: `ffmpeg` on the `PATH`, Playwright's chromium (`cd frontend &&
npx playwright install chromium`, the same one the browser tests use), port
3001 free, and internet access — the model avatars are loaded from Hugging
Face. Commit the new GIF, the new MP4 and the README change yourself.

## Required environment variables

| Variable           | Purpose                                                      |
|--------------------|--------------------------------------------------------------|
| `DEPLOY_USER`      | SSH user on the remote host (required)                       |
| `DEPLOY_HOST`      | Hostname or IP of the remote host (required)                 |
| `DEPLOY_DIR`       | Project path on the remote host, relative to remote home (default `spark-dashboard`) |
| `VITE_BACKEND_URL` | Where Vite proxies `/ws` and `/api` (default `http://localhost:3000`) |

`dev.sh` and `docker-dev.sh` source this file, and `dev.sh` passes `VITE_BACKEND_URL` on
to Vite. Missing `DEPLOY_USER` or `DEPLOY_HOST` causes the script to exit immediately
with a clear message.

Legacy `SPARK_USER` / `SPARK_HOST` / `SPARK_DIR` are still accepted as a
fallback when `DEPLOY_*` are unset; you'll see a one-line deprecation note on
startup.

## Optional environment variables

| Variable                           | Purpose                                                                  |
|------------------------------------|--------------------------------------------------------------------------|
| `SPARK_DASHBOARD_PROVIDER_API_KEY` | Fallback API key for auth-gated engines. Forwarded to the remote backend. |
| `SPARK_DASHBOARD_SIMULATE_GPUS`    | Append N fictive GPUs with simulated data for multi-GPU UI testing (see below). |
| `SPARK_DASHBOARD_PUBLIC_PORT`      | Port of the [public dashboard](../docs/public-dashboard.md) on the remote host. Unset, there is none. |
| `SPARK_DASHBOARD_PUBLIC_BIND`      | Bind address of the public dashboard (default `0.0.0.0`). |

### Testing against an auth-gated vLLM

If vLLM is started with `--api-key`, the dashboard's `/v1/models` lookup
returns `401 Unauthorized` and the engine logs fill with auth errors. To test
the fix in the dev loop:

1. Add the key to your repo-root `.env`:

   ```bash
   SPARK_DASHBOARD_PROVIDER_API_KEY=your-vllm-api-key
   ```

2. Restart `./dev/dev.sh`. On backend start you'll see
   `==> Forwarding SPARK_DASHBOARD_PROVIDER_API_KEY to backend`.
3. In the streamed remote log (`/tmp/spark-dashboard.log`) and the vLLM
   container log, confirm `/v1/models` now returns `200` once, then is **not**
   hit again on every poll — it is cached and re-resolved only on engine
   restart or every 10 minutes. Without a key the dashboard falls back to the
   launch-command model name and stops the per-poll 401 retry storm.

This forwards the **global** key, which also covers auto-detected engines. For
per-endpoint keys across multiple engines, run the binary with `--engine-url`
+ `--engine-api-key` (see [Engine API keys](../docs/configuration.md#engine-api-keys)).

### Simulating extra GPUs

The DGX Spark has a single GB10, so multi-GPU UI paths (per-GPU history keys,
the page's GPU selection, per-GPU event overlays) can't be exercised
against real hardware. Add to your repo-root `.env`:

```bash
SPARK_DASHBOARD_SIMULATE_GPUS=1
```

The backend then appends that many fictive GPUs after the real NVML devices,
indexed past the NVML device count. They ride the normal `gpus` / `gpu_events`
snapshot pipeline: deterministic sine-wave utilization/temperature/power/clocks
over a 5-minute cycle (phase-shifted per index), plus a simulated `thermal`
event near each utilization peak — the frontend can't tell them apart from real
devices except by their `Simulated GPU <n>` name.

Works in both loops: `dev.sh` forwards the variable to the remote backend
launch, and `docker-dev.sh` passes it through compose (see
[`docker.md`](../deploy/docker/docker.md#environment-variables)). Set `0` or
remove the line to return to hardware-only metrics.

## Prerequisites

- **Local machine** (macOS or Linux): Node.js 22.22.2+, 24.15+ or 26+, npm, rsync, ssh
- **Remote host**: Linux with NVIDIA drivers, Rust 1.95+ in `~/.cargo/env`, reachable over SSH
- **SSH key auth** configured — the scripts make many non-interactive SSH calls and will block on password prompts
- Optional: `brew install fswatch` for instant change detection (otherwise the watcher polls every 2s)
