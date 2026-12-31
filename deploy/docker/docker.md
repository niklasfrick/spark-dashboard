# Running spark-dashboard with Docker

Containers are a first-class deployment path, peer to the `cargo install` +
systemd route. The image is published multi-arch (`linux/amd64`, `linux/arm64`)
to **`ghcr.io/niklasfrick/spark-dashboard`**, tagged `:vX.Y.Z`, `:vX.Y`, and
`:latest`.

## Quick start

```bash
docker run --rm --gpus all --pid=host --network host \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v spark-dashboard-state:/var/lib/spark-dashboard \
  --group-add "$(getent group docker | cut -d: -f3)" \
  ghcr.io/niklasfrick/spark-dashboard:latest
```

The dashboard is served on port 3000. `--network host` lets it reach the engines on
the host. With `-p 3000:3000` instead, it runs on a bridge network and does not reach
engines on the host network or in containers on other networks, see [Bridge](#bridge-opt-in). `--group-add` joins the host's docker
group so container-based engine discovery works, see
[The DOCKER_GID gotcha](#the-docker_gid-gotcha). The named volume keeps
[saved dashboards](#saved-dashboards-persistent-state). Prefer Compose for anything
long-lived.

## Prerequisites

- Linux host with NVIDIA drivers.
- [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)
  installed and configured (`--gpus all` / Compose device reservations rely on it).
- Docker Engine with Compose v2 (`docker compose`, not `docker-compose`).

## Compose

`docker-compose.yml` ships host networking, GPU passthrough, the read-only
Docker socket mount, and `pid:host` preconfigured. The compose files live in this
`deploy/docker/` directory — run the commands below from there (`cd deploy/docker`).
Configure it with a `.env` file (copy [`.env.docker.example`](./.env.docker.example)):

```bash
cd deploy/docker
cp .env.docker.example .env
# set DOCKER_GID — see "The DOCKER_GID gotcha" below
docker compose up -d
docker compose logs -f spark-dashboard
```

By default Compose **pulls** `ghcr.io/niklasfrick/spark-dashboard:latest`. To
build from a local checkout instead:

```bash
docker compose build && docker compose up -d
```

Pin a specific version or a dev tag with `SPARK_DASHBOARD_IMAGE` in `.env`:

```bash
SPARK_DASHBOARD_IMAGE=ghcr.io/niklasfrick/spark-dashboard:v0.10.0
```

## Networking modes

### Host (default)

`network_mode: host` lets the dashboard reach engines bound to the host network
(e.g. vLLM started via sparkrun) and discover host processes. The dashboard
listens directly on the host's port 3000. This is the right default for a
single-tenant GPU box. In this mode `SPARK_DASHBOARD_PORT` is the port the app
binds **directly on the host** (there's no port mapping) — set it to move the
dashboard off `:3000`, e.g. when a `cargo install`ed instance already owns 3000.

### Bridge (opt-in)

For network isolation, layer the bridge override:

```bash
docker compose -f docker-compose.yml -f docker-compose.bridge.yml up -d
```

This switches to bridge networking, publishes `3000:3000`, and adds
`host.docker.internal` (→ `host-gateway`) so the container can still reach host
services. **Tradeoff:** engines bound only to the host network are no longer
auto-discovered. Container-based discovery over the Docker socket still works
(`pid:host` is inherited), but the endpoints it finds are the host's view of an
engine container — `localhost:<published port>`, or the container's own IP on
its Docker network — and a bridge-networked dashboard reaches neither. Either:

- publish the engine's port and point `--engine-url` at
  `http://host.docker.internal:<port>`, or
- attach the dashboard to the engine's network; the engine's IP there is then
  reachable and discovered.

Not both: attached to the engine's network and also given
`--engine-url http://<service>:8000`, the dashboard shows the engine twice —
once at your URL, once at the container IP it discovered — because an engine
is identified by its endpoint. In host mode, container IPs are reachable
directly.

## Public dashboard

The public dashboard is a second dashboard that you can show to anyone. Visitors
look at it and cannot change it. It is off until you give it a port in `.env`:

```bash
SPARK_DASHBOARD_PUBLIC_PORT=3001
```

After `docker compose up -d`, edit it from the private dashboard on
`SPARK_DASHBOARD_PORT`, and open `http://<host>:3001` to see what visitors see.

If you downloaded `docker-compose.yml` before this feature existed, setting it in
`.env` does nothing, because that file does not pass it on. Download the file again,
or add `- SPARK_DASHBOARD_PUBLIC_PORT` to its `environment:` list.

**Forward only the public port to the outside, never the private one.** The
private port has no login. Anyone who reaches it can edit both dashboards. On a
host that is itself reachable from the internet, keep host networking and bind the
private dashboard to an address that visitors cannot reach, for example
`SPARK_DASHBOARD_BIND=127.0.0.1`.

The public port serves the public dashboard, the live figures and the app's own
files. Any other path answers 404, `/healthz` and the log viewer included.

The live figures are those of every GPU and engine on the host, whichever panels
the public dashboard shows, so a visitor can read all of them in the browser's
developer tools. In place of an engine address they hold an alias such as
`engine-9c136dfa`, and in place of a model path its last part. The alias keeps the
address off the page and out of the feed, but someone who wants to can work out a LAN
address and its port from it.
[What visitors receive](../../docs/public-dashboard.md#what-visitors-receive) lists the
rest.

Put a reverse proxy or a tunnel in front of the public port, for TLS and for rate
limiting. The app speaks plain HTTP. The public port holds at most 256 connections
open and lets at most 100 visitors watch at once. It limits no rate and does not tell
visitors apart, so without a limit per address one client can take every place. The
proxy needs no path rules. It must pass WebSockets and the browser's `Host` header
through unchanged (nginx: `proxy_set_header Host $host;`).

With bridge networking, add the override that publishes the port:

```bash
docker compose -f docker-compose.yml -f docker-compose.bridge.yml \
  -f docker-compose.bridge-public.yml up -d
```

With plain `docker run --network host`, add `-e SPARK_DASHBOARD_PUBLIC_PORT=3001`. On a
bridge network, add `-p 3001:3001` as well.

## Saved dashboards (persistent state)

The dashboard layout an operator saves in the UI is stored server-side as a
single document, `dashboards.json`, under the container's
`/var/lib/spark-dashboard` — the value of `SPARK_DASHBOARD_STATE_DIR`. Compose
backs that path with a named volume, `spark-dashboard-state`, so the
configuration outlives container replacement:

```yaml
volumes:
  - spark-dashboard-state:/var/lib/spark-dashboard
```

The [public dashboard](#public-dashboard) has a document of its own in the same
volume, `public-dashboard.json`. What this section says of `dashboards.json`
holds for it too.

The same volume holds `retention.json`, the per-model totals and latency
figures the dashboard keeps across restarts
([Per-model retention](../../docs/retention.md)).

`docker compose down && docker compose up -d`, an image upgrade, or a
`docker compose pull` all keep the saved dashboards. **`docker compose down -v`
deletes them** — that is the reset button. Inspect or back up the document
without a shell in the container (there isn't one):

```bash
docker volume inspect spark-dashboard-state         # where it lives on the host
docker run --rm -v spark-dashboard-state:/state -w /state \
  busybox cat dashboards.json > dashboards.backup.json

# restore, keeping the runtime uid's ownership; reload open dashboards after
docker compose stop spark-dashboard
docker run --rm -i -v spark-dashboard-state:/state -u 65532:65532 \
  busybox sh -c 'cat > /state/dashboards.json' < dashboards.backup.json
docker compose start spark-dashboard
```

**The document's format is internal and subject to change** — copy the file
whole, don't generate or hand-edit it. There is no import/export feature, on
purpose; see
[ADR-0002](../../docs/adr/0002-configuration-is-an-opaque-document.md).

With plain `docker run`, pass the volume yourself — otherwise the configuration
lives on the container's writable layer and dies with the container:

```bash
-v spark-dashboard-state:/var/lib/spark-dashboard
```

**Why the mount point already exists in the image:** Docker creates a mount
target the image lacks as a *root-owned* directory, and the container runs as
uid 65532 with no shell and no entrypoint script to `chown` from — a distroless
image has neither. The image therefore ships `/var/lib/spark-dashboard`
pre-created and owned by 65532, and Docker seeds the fresh named volume from it,
ownership included.

That is why `SPARK_DASHBOARD_STATE_DIR` is worth leaving alone. Compose feeds it
to both the mount point and the app, so the two cannot drift — but only the
default path is pre-created in the image, so any other value gives you a
root-owned volume the app cannot write. It then serves reads, refuses writes
with `503`, and marks every response `x-spark-dashboard-read-only: true`. To
relocate the state anyway, use a bind mount you have chowned to `65532:65532`
yourself. The startup log line naming the state directory is the first place to
look:

```bash
docker compose logs spark-dashboard | grep 'state directory'
```

## GPU passthrough

GPU metrics come from **NVML**, not device-file mounts — so no `/dev/nvidia*`
mounting is needed. The Compose file reserves all GPUs via the NVIDIA Container
Toolkit:

```yaml
deploy:
  resources:
    reservations:
      devices:
        - driver: nvidia
          count: all
          capabilities: [gpu]
```

For `docker run`, the equivalent is `--gpus all`. Spark Dashboard monitors all
visible NVIDIA GPUs by default; set `SPARK_DASHBOARD_GPU_INDEX` to focus on one
specific device.

## Environment variables

All are optional; defaults match the binary. Set them in `.env`.

| Variable                            | Default     | Purpose                                              |
| ----------------------------------- | ----------- | ---------------------------------------------------- |
| `DOCKER_GID`                        | `999`       | Host docker group GID for socket access (see below). |
| `SPARK_DASHBOARD_IMAGE`             | `…:latest`  | Image Compose runs when not building from source.    |
| `SPARK_DASHBOARD_PORT`              | `3000`      | Listen port.                                         |
| `SPARK_DASHBOARD_BIND`              | `0.0.0.0`   | Bind address.                                        |
| `SPARK_DASHBOARD_PUBLIC_PORT`       | _(unset)_   | Port of the [public dashboard](#public-dashboard); unset, there is none. |
| `SPARK_DASHBOARD_PUBLIC_BIND`       | `0.0.0.0`   | Bind address of the public dashboard.                |
| `SPARK_DASHBOARD_POLL_INTERVAL`     | `500`       | Sample and engine poll interval (ms).                |
| `SPARK_DASHBOARD_STATE_DIR`         | `/var/lib/spark-dashboard` | Where saved dashboards live; move the volume mount with it. |
| `SPARK_DASHBOARD_GPU_INDEX`         | _(unset)_   | Optional NVML GPU index; unset monitors all GPUs.    |
| `SPARK_DASHBOARD_SIMULATE_GPUS`     | `0`         | Dev aid: append N fictive GPUs with simulated data.  |
| `SPARK_DASHBOARD_PROVIDER_API_KEY`  | _(unset)_   | Fallback API key for auth-gated engines.             |
| `SPARK_DASHBOARD_ENGINE`            | _(unset)_   | Manual engine type(s), comma-separated, paired by position with `_ENGINE_URL`. |
| `SPARK_DASHBOARD_ENGINE_URL`        | _(unset)_   | Manual engine endpoint URL(s), comma-separated.      |
| `SPARK_DASHBOARD_ENGINE_API_KEY`    | _(unset)_   | Per-endpoint API key(s), paired by position with `_ENGINE_URL`; works without `_ENGINE` (e.g. an infernix, Basalt or TensorFold server with a key). |
| `HF_HUB_OFFLINE`                    | _(unset)_   | `1` sends nothing to Hugging Face: no official names, no logos. |
| `RUST_LOG`                          | `info`      | Log filter (`error`/`warn`/`info`/`debug`/`trace`).  |

The three engine variables and `SPARK_DASHBOARD_PUBLIC_PORT` are passed to the
container only when set; leave them unset rather than empty (an empty
`SPARK_DASHBOARD_PUBLIC_PORT` keeps the app from starting, and an empty
`SPARK_DASHBOARD_ENGINE` is read as one engine of type `""` and logs a warning).
See [Engine API keys](../../docs/configuration.md#engine-api-keys) for the pairing rules.

## Health

The container exposes a liveness endpoint at **`/healthz`** (returns `200 ok`).
The image's `HEALTHCHECK` polls it every 30s. Check status with:

```bash
docker inspect spark-dashboard --format '{{.State.Health.Status}}'   # -> healthy
```

It reports that the HTTP server is up — engine/GPU health is surfaced live over
the `/ws` WebSocket in the UI.

## The DOCKER_GID gotcha

Engine discovery reads the host's `/var/run/docker.sock`. The container must
join the host's **docker group GID** to do so. This GID varies by distro
(commonly `999` on Debian/Ubuntu, sometimes `998`/`988`). Find yours:

```bash
getent group docker | cut -d: -f3
```

Set it in `.env` as `DOCKER_GID` (Compose). With plain `docker run`, pass the
equivalent `--group-add "$(getent group docker | cut -d: -f3)"`. On a mismatch
the container still starts but container-based engine discovery silently degrades
— you'll see a one-line "Docker detection unavailable" note in the logs.

## Security tradeoffs

The default configuration is tuned for a trusted single-tenant GPU host and is
deliberately permissive:

- **`network_mode: host`** — no network isolation from the host. Use the bridge
  override if you need it.
- **`pid: host`** — the container sees all host processes (required for
  process-based engine discovery).
- **`/var/run/docker.sock` (read-only)** — read access to the Docker API. Mounted
  `:ro`, but socket access is still powerful; only run this on hosts you trust.

The image itself is hardened: it runs as a non-root user (uid 65532) on
`gcr.io/distroless/cc-debian13`. Distroless ships only glibc and CA
certificates — no shell, no package manager, none of the Debian userland a
`-slim` base carries — which removes essentially the entire OS-package CVE
surface. One operational consequence: there is no shell, so `docker exec
<container> sh` won't work for debugging; the built-in liveness probe runs the
binary's own `healthcheck` subcommand instead of shelling out to `wget`.

## Updating

```bash
docker compose pull && docker compose up -d
```

Or pin to a new explicit `SPARK_DASHBOARD_IMAGE` tag and re-run `up -d`.

## Building / testing locally

Use the dev harness (see [`dev/README.md`](../../dev/README.md)):

```bash
./dev/docker-dev.sh --build-local     # buildx linux/arm64 --load — Dockerfile smoke test
./dev/docker-dev.sh --deploy-remote   # rsync + compose build/up on the remote GPU host
```
