# Spark Dashboard

Real-time hardware and LLM inference monitoring for Linux systems with NVIDIA
GPUs. Developed and tested on the NVIDIA DGX Spark, but works on any Linux
host with NVIDIA drivers — discrete-GPU workstations, DGX boxes, cloud VMs.
A Rust backend collects GPU, CPU, memory, disk, and network metrics alongside
vLLM, SGLang, llama.cpp, infernix, Hibana, Basalt, TensorRT-LLM, TensorFold and DGPP engine
statistics (plus status and loaded models for Ollama) and streams them over WebSocket to
a React frontend.

![Stack](https://img.shields.io/badge/Rust-Axum-orange) ![Stack](https://img.shields.io/badge/React_19-TypeScript-blue) ![Stack](https://img.shields.io/badge/Tailwind_CSS_4-06B6D4) ![Stack](https://img.shields.io/badge/Vite_8-646CFF) ![License](https://img.shields.io/badge/license-MIT-green)

![Spark Dashboard](./docs/spark-dashboard-demo.gif)

## Quick Start

### Install on your Linux host

Run as your normal user on any Linux host with NVIDIA drivers (requires Rust 1.95+):

```bash
cargo install spark-dashboard
sudo ~/.cargo/bin/spark-dashboard service install
systemctl status spark-dashboard
```

The dashboard is now served on port 3000. See [Install on your Linux host](#install-on-your-linux-host-1)
for the full guide, config overrides, and uninstall.

### Run with Docker

Prefer containers? Run the published multi-arch image (needs the
[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)):

```bash
docker run --rm --gpus all --pid=host -p 3000:3000 \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v spark-dashboard-state:/var/lib/spark-dashboard \
  --group-add "$(getent group docker | cut -d: -f3)" \
  ghcr.io/niklasfrick/spark-dashboard:latest
```

`--group-add` puts the container in the host's `docker` group so it can read the
mounted socket and discover engine **containers**. Skip it (or get the GID wrong)
and engine discovery silently falls back to host processes only — containerized
engines won't appear. The named volume keeps saved dashboards across container
replacement; without it they die with the container.

Or with Compose (host networking + GPU + socket mount preconfigured):

```bash
curl -fsSLO https://raw.githubusercontent.com/niklasfrick/spark-dashboard/main/deploy/docker/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/niklasfrick/spark-dashboard/main/deploy/docker/.env.docker.example -o .env
# set DOCKER_GID to your host's docker group: getent group docker | cut -d: -f3
docker compose up -d
```

See [`deploy/docker/docker.md`](./deploy/docker/docker.md) for networking modes, GPU
passthrough, env vars, and troubleshooting.

### Develop locally

```bash
git clone https://github.com/niklasfrick/spark-dashboard.git
cd spark-dashboard
cp dev/.env.example .env           # edit with your remote host's user/host
./dev/dev.sh
```

Open `http://localhost:5173` in your browser. See [`dev/README.md`](./dev/README.md)
for details on what each script does.

## Features

**Hardware Monitoring** (sampled every 500 ms via NVML, sysinfo, procfs)
- GPU utilization, temperature, power draw, clock frequencies, fan speed, PCIe throughput
- GPU event detection — thermal throttling, hardware slowdown, power brake
- CPU aggregate and per-core utilization
- Memory breakdown — CPU RAM and GPU VRAM separately on discrete-GPU hosts,
  or a single unified pool on systems where CPU and GPU share memory
  (e.g. DGX Spark GB10, GH200)
- Swap usage, and memory pressure: the share of the last ten seconds in which a
  task waited for memory. It needs a Linux kernel that reports it in
  `/proc/pressure/memory`
- Disk and network I/O throughput

**LLM Engine Monitoring** (vLLM, SGLang, llama.cpp, infernix, Hibana, Basalt, TensorRT-LLM, TensorFold and DGPP via Prometheus metrics)
- Tokens per second (generation + prompt)
- Time to first token, inter-token latency, end-to-end latency, queue time
- Active/queued requests, batch size, request slots in use
- Where a mixture-of-experts model keeps its experts (GPU cache, host RAM), and a
  map of them that lights up as they are used
- KV cache utilization, prefix cache hit rate
- Automatic engine discovery via process scan and Docker API
- SLO goodput

**Ollama** is detected and shown, but has no metric panels: it exposes no
server-side metrics, so there is nothing to chart and no flag that adds any.
An Ollama engine shows its status, the models it has loaded right now (name,
parameter size, quantization, size) and its GPU; every metric panel bound to it
says "not reported". An Ollama server is one engine however many models come
and go, and one with nothing loaded is running and idle.

**Multi-Engine Support**
- Run and monitor any number of inference engines side by side — each
  supported process or container is detected automatically
- Every engine panel follows the page's engine selection by default, so one
  layout works whether the host runs one engine or four
- Pin a panel to a specific engine to watch two of them at once; a pinned
  panel whose engine is gone says so and keeps its place rather than
  silently showing a different one
- With several engines on a host, each panel names the one it is showing and
  marks the provider of the model it is serving
- The Engine panel shows each model's provider logo from Hugging Face, its
  official name and, under *Model ID*, the id the engine serves it under, which a
  request has to name. Beside them are the status, provider, engine, device and
  what is known of the weights. The engine's own icon stands in for a logo that
  is unknown or fails to load (see [Model names and logos](#model-names-and-logos))

**Dashboard** (arranged by you, stored on the server)

Not a fixed layout with a few toggles: every metric is a panel you place, and a
page is whatever set of panels you choose to put on it.

- **Edit mode** — *Edit layout* to drag, resize, add and remove; live motion
  freezes while you work, and *Save layout* or *Discard* ends the session.
  Outside it panels are fully interactive and never move. On a phone, hold a
  panel's header and drag it up or down the column, or press its arrows. The
  phone keeps that order for itself and your desktop layout stays as it is.
  Resizing waits for a wider screen
- **A palette of every metric** — click a type and it lands in the first free
  slot. In edit mode, the bin on a panel's frame, or *Remove panel* in its
  settings on a narrow panel, takes it off the page again, and *Undo* in the edit
  bar puts the last one removed back
- **Named pages, each with its own URL** — a training view and an idle health
  view kept side by side rather than one compromise. Point a wall display at a
  page's URL and it returns to that page after a reboot
- **The Standard layout** — start a new page from the pre-0.14 fixed dashboard's
  arrangement instead of an empty one, then rearrange it like any other page.
  See [Dashboard pages and kiosk URLs](#dashboard-pages-and-kiosk-urls)
- **Per-page model selection** — a page can show one engine, every engine
  combined, or whatever the host happens to be serving. See
  [Configuring what a page shows](#configuring-what-a-page-shows)
- **Engine rotation for wall displays** — a browser can step a page's engine
  panels through all models and each running engine every 3–20 s, without
  changing what anyone else sees. See
  [Rotating between engines](#rotating-between-engines)
- **A chart type per panel** — figure, gauge, level, line, area, columns, stacked
  area, heatmap, cells or table. The panel's settings offer the types its data can
  fill, and *Auto* is the one recommended for it. See
  [Choosing how a panel is drawn](#choosing-how-a-panel-is-drawn)
- **Per-panel settings** — choose which series it shows, their colors, whether
  its token totals are shortened and its time window (5, 10 or 15 min), retitle
  it, or pin it to a specific GPU or engine instead of following the page
- **Latency statistic** — average, p50, p95 or p99, chosen in a latency panel.
  One choice holds for every panel, and your browser keeps it
- **Alarms in the header** — every panel of the page with a value above its limit
  now, worst first. Click one to go to its panel
- **A status dot beside the clock** — green while values arrive and none is over
  a limit, a ring while nothing is known, and a warning or critical icon once
  a value is over a limit or the connection is lost. Click it for the limits of
  the page, the connection and the dashboard's version
- **Colors of your own** — Classic, the plain default, or another preset for the
  whole dashboard, your own background, accent and series colors, or one color
  for one series. See
  [Choosing colors](#choosing-colors)
- **Day and Night themes** — the dashboard follows your system until you pick one
  in the header, and your browser keeps the choice
- **Fits the viewport** on desktop with no scrolling; stacks into one column on
  a phone, in the reading order of your desktop arrangement until you give it
  one of its own
- **Saved on the server**, shared by everyone who opens the instance, and
  outliving restarts, upgrades and container replacement
- **A public dashboard** — a second, view-only dashboard on a port of its own, to
  show to anyone. You edit it from the private one. Off by default. See
  [Public dashboard](#public-dashboard)
- **Figures that outlast a restart** — token and request totals, averages,
  latencies and goodput are kept per model across engine and dashboard
  restarts, until you reset them. See [Per-model retention](#per-model-retention)
- 15-minute rolling history, kept by the server so a page opens with its charts
  filled. Charts scroll between samples, and pointing at one marks the same moment
  on every chart of the page
- Automatic reconnect. The header says when the connection is lost or no new values
  arrive, and which moment the values on screen are from

Every panel the palette offers:

| Group | Binds to | Panels |
| --- | --- | --- |
| Per-GPU hardware | One GPU, by NVML index | GPU utilization, GPU temperature, GPU power, GPU clock, GPU memory, GPU fan, GPU PCIe, GPU events |
| Host-wide hardware | Nothing | CPU utilization, CPU cores, Memory, Disk I/O, Network |
| Engines | One engine, by endpoint | Engine, Prefill throughput, Decode throughput, Latency, SLO goodput, Requests, Cache, Speculative decoding, Experts, Expert activity, Inference requests, Logs |
| Engines | Nothing — every engine at once | All engines |

## Architecture

```
┌──────────────────────┐         WebSocket (JSON)         ┌────────────────────┐
│     Rust Backend     │ ──────────────────────────────▶  │  React Frontend    │
│                      │                                  │                    │
│  Tokio tasks:        │                                  │  useMetrics hook   │
│  ├─ metrics_collector│ feed: broadcast + 15 min history │  ├─ WebSocket conn │
│  │  (GPU/CPU/mem/…) ─┼──▶ feed ─▶ ws_handler ──▶ client │  ├─ metrics store  │
│  └─ engine_collector │                                  │  └─ circular bufs  │
│     (vLLM/Docker)    │                                  │                    │
│                      │  Static files (rust-embed)       │  Tailwind CSS      │
│  Axum router         │ ◀──── production only ─────────  │  gridstack         │
└──────────────────────┘                                  └────────────────────┘
  Linux host (e.g. DGX Spark)                                  Browser
```

Two independent Tokio tasks run in parallel — one for hardware metrics (NVML,
sysinfo, procfs) and one for engine detection/polling, both every
`--poll-interval` (500 ms by default). Each snapshot goes out to all connected
WebSocket clients and is kept for 15 minutes. A client that connects to
`/ws?since=<ms>` first gets the kept snapshots stamped after `since`, as one
gzipped JSON array, so it can open its charts on that history. In
production the frontend is embedded in the binary via `rust-embed`; in
development, Vite serves the frontend locally and proxies API/WebSocket
traffic to the remote backend.

## Configuration

The dev scripts read their config from a repo-root `.env` file (an installed
service reads `/etc/spark-dashboard/config.env`, see
[Managing the service](#managing-the-service)). Copy the template and edit:

```bash
cp dev/.env.example .env
```

| Variable           | Purpose                                                                              |
| ------------------ | ------------------------------------------------------------------------------------ |
| `DEPLOY_USER`      | SSH user on the remote host (required)                                               |
| `DEPLOY_HOST`      | Hostname or IP of the remote host (required)                                         |
| `DEPLOY_DIR`       | Project path on the remote host, relative to remote home (default `spark-dashboard`) |
| `VITE_BACKEND_URL` | Where Vite proxies `/ws` and `/api` (default `http://localhost:3000`)                |

Legacy `SPARK_USER` / `SPARK_HOST` / `SPARK_DIR` are still accepted as a
fallback when `DEPLOY_*` are unset — `dev.sh` prints a one-line deprecation
note. `dev.sh` and `docker-dev.sh` source this file, and `dev.sh` passes
`VITE_BACKEND_URL` on to Vite. `.env` is gitignored — never commit it.

## Install on your Linux host

The dashboard runs as a supervised `systemd` service. Two install paths; both
build from source on the host.

### Option A — via cargo (recommended)

```bash
# On the host. Requires Rust 1.95+, NVIDIA drivers, and internet access.
cargo install spark-dashboard
sudo ~/.cargo/bin/spark-dashboard service install
systemctl status spark-dashboard
```

`cargo install` pulls the crate from [crates.io](https://crates.io/crates/spark-dashboard)
and compiles it locally. `service install` copies the binary to
`/usr/local/bin`, creates a locked-down `spark-dashboard` system user (added
to `video`, `render`, `docker` groups for NVML and Docker access), writes the
systemd unit, and enables it.

> **Why the explicit `~/.cargo/bin/` path?** `cargo install` drops the
> binary in `~/.cargo/bin`, which isn't on `sudo`'s sanitized `secure_path`
> and isn't always on the user's interactive PATH either (depends on how
> Rust was installed). Passing the absolute path makes the command work
> regardless. After `service install` copies the binary to `/usr/local/bin`,
> subsequent `sudo spark-dashboard …` calls (e.g. `service status`,
> `service uninstall`) resolve normally.

### Option B — from a local checkout

Use this when you want to install without crates.io (audit the source,
air-gapped install, or deploy an unreleased commit).

```bash
# On the host. Run as your normal user — the script escalates to sudo
# only for the systemd wiring step.
git clone https://github.com/niklasfrick/spark-dashboard.git
cd spark-dashboard
./deploy/host/install.sh
```

This builds the frontend (`npm run build`) and the Rust binary
(`cargo build --release`), then hands off to the same `service install`
logic as Option A. You'll be prompted for your sudo password once, when
the service is installed.

### Managing the service

```bash
sudo systemctl {start|stop|restart} spark-dashboard
journalctl -u spark-dashboard -f          # follow logs
sudo spark-dashboard service status       # same as `systemctl status`
```

Optional overrides live in `/etc/spark-dashboard/config.env` — set
`SPARK_DASHBOARD_PORT`, `SPARK_DASHBOARD_BIND`, `SPARK_DASHBOARD_PUBLIC_PORT`,
`SPARK_DASHBOARD_PUBLIC_BIND`, `SPARK_DASHBOARD_POLL_INTERVAL`,
`SPARK_DASHBOARD_GPU_INDEX`, `SPARK_DASHBOARD_STATE_DIR`,
`SPARK_DASHBOARD_PROVIDER_API_KEY`, `HF_HUB_OFFLINE`, `RUST_LOG`, or any other variable listed
under [CLI options](#cli-options), then `sudo systemctl restart spark-dashboard`.

### Upgrade

```bash
# Option A
cargo install --force spark-dashboard && sudo ~/.cargo/bin/spark-dashboard service install

# Option B
cd spark-dashboard && git pull && ./deploy/host/install.sh
```

Re-running `service install` is idempotent: it stops the service, swaps the
binary, and starts it again, preserving `/etc/spark-dashboard/config.env`.

### Uninstall

```bash
sudo spark-dashboard service uninstall         # keep /etc/spark-dashboard
sudo spark-dashboard service uninstall --purge # also remove /etc/spark-dashboard
```

Neither form touches `/var/lib/spark-dashboard`, so saved dashboards survive an
uninstall/reinstall cycle. Remove that directory by hand to start clean.

### CLI options

```
spark-dashboard [OPTIONS]                 run the server (default)
spark-dashboard service install [--prefix /usr/local]
spark-dashboard service uninstall [--purge]
spark-dashboard service status
spark-dashboard healthcheck [--port 3000]  probe /healthz, exit 0 or 1

  -p, --port <PORT>           Listen port [default: 3000] [env: SPARK_DASHBOARD_PORT]
  -b, --bind <BIND>           Bind address [default: 0.0.0.0] [env: SPARK_DASHBOARD_BIND]
      --public-port <PORT>    Port of the public dashboard; unset, there is none [env: SPARK_DASHBOARD_PUBLIC_PORT]
      --public-bind <ADDR>    Bind address of the public dashboard [default: 0.0.0.0] [env: SPARK_DASHBOARD_PUBLIC_BIND]
      --poll-interval <MS>    Sample and engine poll interval ms [default: 500] [env: SPARK_DASHBOARD_POLL_INTERVAL]
      --state-dir <DIR>       Directory for saved state [default: /var/lib/spark-dashboard] [env: SPARK_DASHBOARD_STATE_DIR]
      --gpu-index <IDX>       Optional NVML GPU index to monitor [env: SPARK_DASHBOARD_GPU_INDEX]
      --simulate-gpus <N>     Append N fictive GPUs with simulated data (dev aid) [env: SPARK_DASHBOARD_SIMULATE_GPUS]
      --demo                  Run on simulated GPUs, engines and host metrics only (demos, screenshots) [env: SPARK_DASHBOARD_DEMO]
      --engine <TYPE>         Manual engine type: vllm, sglang, llamacpp, infernix, hibana, basalt, tensorrt-llm, tensorfold, dgpp or ollama [env: SPARK_DASHBOARD_ENGINE]
      --engine-url <URL>      Manual engine endpoint (requires --engine) [env: SPARK_DASHBOARD_ENGINE_URL]
      --engine-api-key <KEY>  API key for an endpoint, paired by index with --engine-url [env: SPARK_DASHBOARD_ENGINE_API_KEY]
      --provider-api-key <KEY> Fallback API key for any endpoint [env: SPARK_DASHBOARD_PROVIDER_API_KEY]
      --enable-log-viewer     Stream engine container logs at /ws/logs (Linux only, off by default) [env: SPARK_DASHBOARD_ENABLE_LOG_VIEWER]
```

On multi-GPU hosts, Spark Dashboard monitors all available NVIDIA GPUs by
default. Use `--gpu-index` to focus on one device. Engines are auto-detected via
process scan and Docker API (vLLM, SGLang, llama.cpp, infernix, Hibana, Basalt,
TensorRT-LLM, TensorFold, DGPP and Ollama, on their default ports 8000, 30000, 9931 (8080
before llama.cpp v0.7.0), 8080, one per Hibana target from 30001, 8080, 8000, 8080, 8080, and
11434).
A containerized engine is probed on the host network, on the host port that
publishes its listening port (then on any other port it publishes), or — on a
bridge or Compose network — on the container's own IP on that network.
Container-IP probing works when the dashboard runs natively or host-networked
(the default Compose setup). A dashboard in a bridge-networked container
reaches neither a container's IP on another network nor a port published on
the host's localhost: publish the engine's port and point `--engine-url` at
`http://host.docker.internal:<port>`, or attach the dashboard to the engine's
network — one or the other, since with both the engine shows up twice, once at
your URL and once at the container IP it was discovered on
([details](deploy/docker/docker.md)). A container IP is not a stable identity:
Docker may hand the container another one after `docker compose down`/`up`, a
daemon restart or a reboot, and the dashboard then sees a new engine — saved
panel bindings, SLO settings, history and per-endpoint API keys are keyed by
the endpoint and stay with the old one. For a stable endpoint, publish the
port, or pin the container's address on its network (`ipv4_address` in
Compose).
A container that is found but doesn't answer is logged once at `info`, with the
endpoints tried and its network mode.
Use `--engine` and `--engine-url` to override when auto-detection doesn't work. For a host-systemd installation, put the same
values in `/etc/spark-dashboard/config.env` as `SPARK_DASHBOARD_ENGINE` and
`SPARK_DASHBOARD_ENGINE_URL`; comma-separated engine and URL values are paired
by position.

SGLang publishes its metrics endpoint only when started with `--enable-metrics`;
without it the dashboard still shows the engine's status, model and GPU, and
every metric panel names the flag instead of guessing. SGLang reports the
metric groups its version exposes — acceptance rate and length for speculative
decoding are gauges there, so vLLM's draft/accepted token counters stay "not
reported" on an SGLang engine.
SGLang counts a request's tokens only when the request finishes. The live decode
rate is therefore SGLang's own `sglang:gen_throughput` gauge. The average decode
rate and both prompt rates are read as requests finish, over the time those
requests ran, so the live prompt rate stays at 0 until the first one finishes.

llama.cpp (`llama-server`) is detected with no configuration: a host process or
a container running `llama-server` is found and confirmed as llama.cpp by its
own API. It listens on its `--port` or `LLAMA_ARG_PORT`, otherwise on its
default: 9931 from llama.cpp v0.7.0, 8080 on earlier releases and in the
official Docker image; when the dashboard can't read which, it tries both. A
container is reached like any other engine's (see above): on the host network,
on the host port that publishes its listening port, or on its own IP. To
point at one by hand, pass `--engine llamacpp` (`llama.cpp` and `llama-cpp` are
accepted too) with `--engine-url`. It reports throughput, running and queued
requests, mean inter-token latency and speculative decoding; everything else
(time to first token, end-to-end latency, queue time, KV and prefix cache,
percentiles) reads "not reported" rather than a stand-in value. Like SGLang, it
publishes metrics only when started with `--metrics`; without it every metric
panel says metrics are off and names the flag. If the server was started with
`--api-key`, its metrics endpoint needs the dashboard's key too: pass it with
`--engine-api-key`, or with `--provider-api-key` (`SPARK_DASHBOARD_PROVIDER_API_KEY`)
for an auto-detected server; otherwise the panels say authentication is
required. The model processes behind Ollama, and the
children of a llama.cpp router, never show up as engines of their own; a router
(started with no model) shows as running with nothing reported. The dashboard's
polling does not keep a server from sleeping under `--sleep-idle-seconds`: it
reads `/slots` only while requests are running.

infernix (`infernix-serve`) is detected with no configuration: a host process
running `infernix-serve`, or a container whose command runs it (the image name
does not matter), is found and confirmed as infernix by its own `/health` and
`/metrics`. It listens on its `--port` and `--host`, otherwise on 8080; to point
at one by hand, pass `--engine infernix --engine-url http://<host>:<port>`. A
launch with `--config <file>` can set its host, port and model in that file,
where detection does not look: a host process is then probed on port 8080 only
(a container on the ports it publishes), so pin such a server with
`--engine infernix --engine-url …`. Started with an API key, infernix answers
only `/health` to requests that do not carry it, so give the dashboard the same
key, paired with its URL:

```bash
spark-dashboard --engine infernix --engine-url http://localhost:8000 --engine-api-key <KEY>
# or: SPARK_DASHBOARD_ENGINE=infernix SPARK_DASHBOARD_ENGINE_URL=http://localhost:8000 \
#     SPARK_DASHBOARD_ENGINE_API_KEY=<KEY>
```

The URL must name the endpoint detection finds: its scheme, host and port. The
key is paired with that endpoint, `localhost`, `127.0.0.1` and `[::1]` counting
as one host, so a key given for `http://127.0.0.1:8000` reaches a server found
as `http://localhost:8000`. Pinned with `--engine`, such a URL is the server
detection finds there too, one engine shown at the URL you gave; one naming the
host otherwise (its LAN address for `localhost`) makes two engines of one
server. A server started without `--host` or bound to
`0.0.0.0` or `::`, and a container port published on every interface or on a
loopback address, is found as `http://localhost:<port>`; a server bound to a
named address (`--host 127.0.0.1` too) is found as that address. The fallback
key, `--provider-api-key`, covers an auto-detected server without a URL. The
dashboard never reads a key from the process; without one the panels say
authentication is required. It reports throughput, running, queued and
preempted requests, the request total, time to first token and end-to-end
latency (mean and percentiles), queue time, KV and prefix cache, and speculative
decoding (MTP and draft counters). Time per output token (mean only) and
per-request decode speed come from its decode counters: decode tokens over the
request-seconds of decode, each decode round's wall time counted once for every
request in the round. A decode round's wall time leaves out the time a prefill
holds decode up, so the figure can read a little faster than vLLM's for the same
load. Both are token-weighted (total request-seconds over total decode tokens),
where vLLM's average per-request TPOT. Batch size, inter-token latency and TPOT percentiles read "not reported":
infernix has no series that measures them.
KV cache utilization is the share of KV pages eviction cannot free right now:
pages the prefix cache keeps but can evict count as free, as on vLLM. What
infernix's used-pages gauge counts depends on the model's architecture, which
the dashboard reads once per server start from the JSON view of `/metrics`:
for `Qwen4ExpForCausalLM`, `Qwen3_5ForCausalLM` and `Qwen3_5MoeForCausalLM` it
counts the evictable pages, which are taken off; for `Inkling2LoopForCausalLM`
it leaves them out already. For any other architecture, and until the
dashboard has read it, KV cache utilization stays blank. The model name comes
from `/v1/models`. infernix has no `--demo` simulator.

Hibana (`hibana serve`) is detected with no configuration: a host process
running `hibana serve` (or `sharar serve`, its former name) — on its own or
behind its venv's Python, `python -m hibana`, `uv run` or `sudo` — or a
container whose command runs it, is found and confirmed as Hibana by its
`/health` and by `/v1/models` listing a model owned by `hibana`. A container
only named like Hibana must show `hibana serve` among its processes; the image
name does not matter. It listens on its `--port`, otherwise on `HIBANA_PORT`
when the dashboard can read the server's environment, otherwise on its
target's port: 30001 for `27b`, 30004 `flashnext`, 30005 `nemotron`, 30006
`bolt`, 30007 `inkling` and 30008 `qwen4` (the target named on the command line,
else by `HIBANA_TARGET`, else `27b`). Its address is `--host`, else
`HIBANA_HOST`, probed on localhost when it binds every interface. Each of these
settings is read by its former `SHARAR_` name too. A port set only in Hibana's
config file is not read: point at such a server with `--engine hibana
--engine-url http://<host>:<port>`. Tensor-parallel serving (`--tp 2`) is untested; the
`hibana engine` ranks it starts are not matched on their own. It
reports throughput, running and queued requests, the request total, and the
time-to-first-token p50 and p95 Hibana computes over its most recent requests
(up to 2048). It keeps no TTFT mean and no histogram, so the TTFT tile reads
"not reported" at the mean and at p99, as do SLO goodput, end-to-end latency,
inter-token latency, time per output token, queue time, batch size, KV and
prefix cache, preemptions and speculative decoding. The model name comes from
`/v1/models`. Hibana has no `--demo` simulator.

Basalt (`basalt serve`) is detected with no configuration: the Python server
`basalt serve` starts (`python -m serve.server --engine-bin …/basalt`, behind
`sudo` too), or a container whose command runs `basalt serve`, is found and
confirmed as Basalt by its `/health`, which names it and needs no key. A
container only named like Basalt must show that server among its processes;
the image name does not matter. The engine binary it runs as a child
(`basalt --serve`) opens no port and never shows up as an engine of its own. It
listens on its `--port`, otherwise on 8080 (the official image's `EXPOSE` too),
at its `--host`, probed on localhost when it binds every interface. A port set
only in its config file (`--config`) is not read: point at such a server with
`--engine basalt --engine-url http://<host>:<port>`. Started with an API key
(`--api-key-file`), Basalt answers only `/health` without it: its status and
model still show, and its metric panels say authentication is required until
the dashboard has the key, given as for infernix above (`--engine-api-key`
paired with the URL, or `--provider-api-key`). It reports throughput, running
and queued requests against its request slots, the request total, prefix cache
hits, speculative decoding (from its per-position draft counters), and time to
first token, end-to-end latency and time per output token (means, percentiles
and SLO goodput). Its time to first token runs from a request's arrival, so it
includes the time the request queued; queue time on its own, batch size,
inter-token latency, KV cache use and preemptions read "not reported". Basalt
adds a request's tokens to its counters only when it finishes, so while
requests run the live decode rate adds what they have generated so far, from
`/slots`; the live prefill rate is Basalt's own read rate, shown at the poll
after a read reports it, and never the read before's. The average decode rate
is the tokens of finished requests over the time they decoded, so it moves as
each one finishes. Basalt does not time raw completions (`/v1/completions` and
its KoboldCpp routes): they count in the tokens, the average and the request
total, but not in the latencies or SLO goodput, whose panels then say how many
requests they cover. Serving a mixture-of-experts model, it also fills the Experts
panel: how many of the routed experts its GPU expert cache holds, the GPU
memory that cache takes, and the host RAM their copy takes. On a GB10 both come
out of the one unified memory pool; the panel shows them side by side and never
adds them up. The Expert activity panel, which you add to a page from the palette,
is a map of the same experts: a cell lights up while the model looks its experts up
and cools down after. Basalt
v0.7.3 and later send up to 576 cells that hold them all, 17 or 18 of 10,240 to a
cell. v0.7.2 sends one expert to a cell, 640 of them as a sample. While all
experts are in the GPU cache it counts no lookups, and the map stays dark; update
Basalt to see them. For a dense model both panels say "not reported". The dashboard
never reads Basalt's state stream, request monitor, `/status` or logs. Basalt has
no `--demo` simulator. Notes on its routes and metrics are in
[docs/engines/basalt.md](docs/engines/basalt.md).

TensorRT-LLM (`trtllm-serve`) is detected with no configuration: a host
process running `trtllm-serve` (by any path, as its console script under
Python, or as `python -m tensorrt_llm.commands.serve`, behind `sudo` too), or a
container whose command runs it, also behind NVIDIA's entrypoint, is found and
confirmed as TensorRT-LLM by its `/v1/models`, which lists the model as owned
by `tensorrt_llm`. NVIDIA's image (`nvcr.io/nvidia/tensorrt-llm/release`) or a
container named after TensorRT-LLM counts only once a `trtllm-serve` process
runs in it: the image runs benchmarks and shells as much as servers. Its other
subcommands (`disaggregated`, `mm_embedding_serve`, `embeddings`) and a
`--grpc` server are not detected. The processes it runs (`prte`, the MPI
worker that holds the GPU memory, and the children 1.4 starts with its own
arguments) are its PIDs, never engines of their own. It listens on its
`--port`, otherwise on 8000, at its `--host` (default `localhost`, so a
container must be started with `--host 0.0.0.0` to be reachable through a
published port). Point at a server the scan misses with `--engine tensorrt-llm
--engine-url http://<host>:<port>` (`trtllm`, `trt-llm` and `tensorrtllm` work
too). It serves metrics only when its `--config` YAML turns them on; the
requests in flight, KV cache and request slots need the second key:

```yaml
return_perf_metrics: true      # mounts /prometheus/metrics
enable_iter_perf_stats: true   # requests running and waiting, KV cache, slots
```

Without the first, every metric panel says the engine is running with metrics
off and names `return_perf_metrics: true`. It reports throughput, the request
total, queue time, prefix cache hits (the prompt tokens served from the KV
cache), speculative decoding (from its per-request draft counters), and time
to first token, end-to-end latency and time per output token (means,
percentiles and SLO goodput); batch size, inter-token latency and preemptions
read "not reported". TensorRT-LLM adds a request's tokens to its counters only
when the request finishes, and has no counter of the tokens in flight, so its
throughput moves only when requests finish. Between finishes the live
throughput holds the last reading. From 1.4.0rc5 it holds until the server
shows no request running or waiting. On earlier releases it holds for as long
as the last finished requests ran, then reads 0. It reads 0 tok/s until the
first request finishes.
The tokens that finish are then read over the time their requests ran, their
end-to-end latency less the time they waited for a slot: one 1,500-token answer
of 38 s reads 39 tok/s as it ends, eight requests that finish together read
their sum, a client that sends one request after another reads its own speed,
and requests that finish a second apart read the rate the engine served at
while they ran, not the tokens over that second. While some requests of a
batch still run, the rate counts only those that finished and reads low. The
average is the tokens over the time requests were being served, with time they
shared counted once. Prompt throughput is read the same way. Running and queued requests, KV cache use and
request slots show only from TensorRT-LLM 1.4.0rc5 on, read off its
`/version`: earlier releases refresh those gauges only as a request finishes,
so they read "1 running" on an idle server and never show a queue, and the
dashboard says "not reported" rather than show them. The dashboard reads `/prometheus/metrics` only, never the JSON `/metrics`, whose
every read takes stats away from other readers. TensorRT-LLM has no `--demo`
simulator. Notes on its routes and metrics are in
[docs/engines/tensorrt-llm.md](docs/engines/tensorrt-llm.md).

TensorFold (`tensorfold-native serve`) is detected with no configuration: a
host process running `tensorfold-native serve`, `tensorfold serve` or a family
build's `tensorfold-<family> serve` (by any path, or the Python server's
`python -m tensorfold serve`, behind `sudo` too), or a container whose command
runs it, is found and confirmed as TensorFold by the `Server: TensorFold`
header every answer carries. The official image
(`ghcr.io/ashhart/tensorfold`) or a container named after TensorFold counts
only once a `tensorfold-native serve` process runs in it: the image's
entrypoint runs every subcommand. It listens on its `--port`, otherwise on
8080, at its `--host` (default `127.0.0.1`, so a container must be started with
`--host 0.0.0.0`). Not detected: the servers `tensorfold start`, `chat`,
`benchmark` and the router spawn on `--port 0`, on the host or in a container,
a server on `--unix-socket` or `--listen-fd`, and a port set only in a
`--config` file (such a server is probed on 8080 only); point at one with
`--engine tensorfold --engine-url http://<host>:<port>`. Its metrics are always
on. Started with an API key (`--api-key-file` or `TENSORFOLD_API_KEY`, which
`tensorfold start` requires), it answers only `/health` without it: its status
still shows, and its metric panels say authentication is required until the
dashboard has the key, given as for infernix above (`--engine-api-key` paired
with the URL, or `--provider-api-key`), or until it is launched with
`--metrics-open`. It reports throughput, running and queued requests against
its request slots (its `--parallel` lanes), the request total, KV cache use,
speculative decoding (its MTP counters), and time to first token, end-to-end
latency and time per output token (means, percentiles and SLO goodput); prefix
cache hits once it keeps prompt states, preemptions once it counts one, and
queue time only when started with `TENSORFOLD_PHASE_METRICS=1`. Batch size and inter-token latency read "not
reported". TensorFold adds a request's tokens to its token counters only when
it finishes, so the throughput is read off its scheduler's counters, which
count each token as it is decoded or prefilled: the live rate is the tokens
since the last poll over the seconds since, and the average the tokens over
the seconds requests were decoding. An engine that publishes no scheduler
counters (a family round planner, such as Flash Next's) has its throughput read
as TensorRT-LLM's is: the tokens of the requests that finished over the seconds
they decoded and prefilled, held between finishes while requests run. Started
with `--idle-unload`, it parks its model when idle, and the dashboard's
polling does not keep it loaded: a parked engine shows as running and idle,
with rates, requests and KV cache 0 and its totals carrying on, never as
restarted, and it reloads on the next request.
Verified against v1.4.2. TensorFold has no `--demo` simulator. Notes on its
routes and metrics are in [docs/engines/tensorfold.md](docs/engines/tensorfold.md).

DGPP (`dgpp-serve`) is detected with no configuration: a host process running
`dgpp-serve` (behind `sudo` too) at rank 0 (`--rank` absent or `--rank 0`), or
a container whose command runs it, is found and confirmed as DGPP by `/health`
(`"status": "ok"`) and `/v1/models` (`owned_by: "dgpp"`). Peer ranks
(`--rank > 0`) and `--memory-plan` dry runs serve no OpenAI HTTP API and are
ignored, in a container too; a container named or tagged after DGPP counts only
once a `dgpp-serve` process runs in it. It is probed on its `--port`, otherwise
on 8080, at its `--bind-host` when that is an IPv4 address. The dashboard never
opens a `--config` file: launched with one and no `--port`, DGPP is looked for on
8000, 18080 and 8080, and a server on any other port set only in that file is not
found unless its container publishes that port, nor is one on `--port 0`. Point
at it with `--engine dgpp --engine-url http://<host>:<port>`: both flags are
needed, and the URL is polled as DGPP without being probed first.
Each poll reads `/metrics/prometheus` (not `/metrics`, which returns JSON):
it reports throughput, running and queued requests against `request_slots`
(`dgpp_max_concurrent_requests`), request total, queue time, KV cache use,
prefix cache (when `dgpp_prefix_cache_slots > 0`), speculative decoding (when
`dgpp_spec_decode_depth > 0`), and all four latency distributions (TTFT, E2E,
ITL, and TPOT means, percentiles, and SLO goodput). DGPP measures ITL per engine
pass, not per token: with speculative decoding a pass delivers several tokens, so
ITL reads higher than TPOT. Batch size, preemptions, and expert placement read
"not reported". Verified against responses captured from build
`0.4.0+gb3a0f9979b90.dirty`, and on 2026-12-18 against a live DGPP 0.4.2
(`0.4.2+g5f96b86931a3`) on a DGX Spark, where the values matched
`/metrics/prometheus`. TTFT percentiles can read higher than any real request
because DGPP's histogram buckets are coarse. DGPP has no `--demo` simulator. Notes on its routes and metrics are in
[docs/engines/dgpp.md](docs/engines/dgpp.md).

Ollama has no metric panels, and unlike SGLang no flag changes that: it exposes
no server-side metrics at all. The dashboard still shows the engine's status,
the models it has loaded now (name, parameter size, quantization, size) and its
GPU, and every metric panel bound to it says "not reported". Detection needs no
configuration: a host process running `ollama serve` or a container from the
`ollama/ollama` image is found and confirmed as Ollama by its own API
(`/api/version` and `/api/ps`), on port 11434 or where `OLLAMA_HOST` binds it
when the dashboard can read the server's environment. A native Ollama usually
runs as its own user, so its environment is unreadable; if it listens anywhere
but the default, pass `--engine ollama --engine-url http://<host>:<port>`.

For auth-gated deployments (e.g. vLLM started with `--api-key`), pass
`--engine-api-key` (index-paired with `--engine-url`) or set
`SPARK_DASHBOARD_PROVIDER_API_KEY` as a global fallback covering auto-detected
engines too. Model info is resolved from `/v1/models` once and cached —
re-resolved only on engine restart or every 10 minutes — so an auth-gated
engine is no longer hit on every poll tick.

### Model names and logos

The dashboard shows which published model an engine serves and who made it, for
every engine type: an infernix that serves `qwen4-35b-a3b` from
`Qwen4-35B-A3B-NVFP4-FastQ-RHT16-Infernix.infernix` shows Qwen4-35B-A3B and Qwen's
logo. It asks Hugging Face, with these clues, best first:

1. a repo: the one on the engine's command line or in its hub-cache path, what
   vLLM says it loaded, an Ollama model from `hf.co/`, or a served name that is a repo
2. the name of the model file or directory on the engine's command line
3. the name the engine serves the model under, such as Ollama's `qwen3:8b`

A quantized copy or a re-upload counts as the model it is a copy of, and a
finetune as its own maker's model. A name must equal the published one, but for
case, separators, quantization endings, and words commonly left out, such as
`instruct`. A name with no equal stays as it is served, and so does one without
a digit, such as the alias `spark-local-small`.

**A model's name or file name is sent to huggingface.co to find it**, private
ones too. Of a path only the last part is sent, never its directories. The one
exception is a model directory given as a relative path of two parts
(`models/my-model`), which looks like a repo and is sent whole. A model file
(`models/my-model.gguf`) never is. Each clue is asked once per dashboard start,
and again after a minute if that failed. To send nothing at all, set
`HF_HUB_OFFLINE=1` in the dashboard's own environment (not the engine's). The
official names, the logos and the model details from Hugging Face then stay
empty, and everything else works.

### Dashboard configuration API

The dashboard configuration is a single document shared by everyone who opens
the instance, stored at `<state-dir>/dashboards.json`. The server keeps it as
opaque bytes — it never parses or validates the contents, and enforces only a
1 MiB size cap. Writes are atomic, and last write wins.

Both deployments arrange for `<state-dir>` to be `/var/lib/spark-dashboard`, the
binary's default:

| Deployment | Where it lives                    | Provided by                                        |
| ---------- | --------------------------------- | -------------------------------------------------- |
| systemd    | `/var/lib/spark-dashboard`        | the unit's `StateDirectory=` grant, created and chowned to the service user on start |
| Docker     | the `spark-dashboard-state` volume | the Compose named volume; survives everything short of `down -v` |

The document therefore outlives restarts, upgrades and container replacement.
Override the location with `--state-dir` / `SPARK_DASHBOARD_STATE_DIR` — under
systemd that also needs a unit override, since `ProtectSystem=strict` leaves the
granted state directory the only writable path.

**Backing it up is copying the file.** There is deliberately no import/export
feature; the location is documented instead, so an operator can copy a
configuration to another host or keep a snapshot before experimenting:

```bash
# systemd
sudo cp /var/lib/spark-dashboard/dashboards.json ~/dashboards.backup.json
sudo systemctl stop spark-dashboard                                   # restore
sudo install -o spark-dashboard -g spark-dashboard -m 644 \
  ~/dashboards.backup.json /var/lib/spark-dashboard/dashboards.json
sudo systemctl start spark-dashboard

# Docker — see deploy/docker/docker.md for the volume commands
```

Stop the service first so the copy cannot land under a write, and **reload any
open dashboard afterwards**: a browser still holding the pre-restore document
would put it straight back on its next save.

> **The document's format is internal and subject to change.** It is the
> frontend's own versioned state, not a stable contract
> ([ADR-0002](./docs/adr/0002-configuration-is-an-opaque-document.md)) — copy the
> file whole, don't generate or hand-edit it. A document written by a newer build
> is refused by an older one, which falls back to the default preset with a
> banner rather than failing.

```
GET    /api/dashboard   the document, or 204 when none is stored
PUT    /api/dashboard   replaces it wholesale (204 on success)
DELETE /api/dashboard   removes it, resetting to the default preset (204)
```

`204` on read means "nothing saved" rather than an error — a fresh install and
a reset look identical, and the dashboard renders its default preset for both.
A write over the cap is rejected with `413`, leaving the stored document
untouched.

Every response carries `x-spark-dashboard-read-only`. It is `true` when the
state directory was not writable at startup, in which case reads still work,
writes are refused with `503`, and the dashboard shows a read-only banner
instead of pretending a save succeeded. A write that fails for some other
reason — a full disk, say — returns `500` and leaves the header `false`.

```bash
curl -i localhost:3000/api/dashboard                       # read
curl -X PUT localhost:3000/api/dashboard -d '{"pages":[]}' # save
curl -X DELETE localhost:3000/api/dashboard                # reset
```

Unmatched paths under `/api` return `404` rather than the app shell.

While there is a [public dashboard](#public-dashboard), `/api/public-dashboard`
does the same for its document, `<state-dir>/public-dashboard.json`, which you back
up in the same way. Both routes then also answer with
`x-spark-dashboard-public-port`, the port it is served on.

### Per-model retention

The token totals, request totals, latency means and percentiles, SLO goodput
and average tok/s of an engine are kept per model, so they outlast a restart
of the engine and a restart of the dashboard. They are stored at
`<state-dir>/retention.json`, beside the dashboard configuration, and written
every ten seconds while they change. Gauges and the current tok/s are live
readings and are not kept.

A model's figures are kept under its engine type, endpoint and model name
together. The same model on two endpoints has two sets of figures, and a model
that returns to an endpoint after another one ran there picks its figures up
again. Requests an engine serves while the dashboard is down are counted when
the dashboard returns, as long as the engine did not restart in between. Each
engine in the metrics snapshot carries `retained_since`, the moment its
model's figures began.

The **Requests** panel shows since when its model's figures count (*Since …*);
click it to reset them. The same reset over HTTP:

```
DELETE /api/retention?engine_type=<type>&endpoint=<url>&model=<name>
```

`engine_type`, `endpoint` and `model` are the engine's own `engine_type`,
`endpoint` and `model.name` from the metrics snapshot, URL-encoded. Leave
`model` out for an engine that reports no model name. The answer is `204`,
also when nothing was kept for that model. A read-only instance answers `503`.

```bash
curl -X DELETE -G localhost:3000/api/retention \
  --data-urlencode engine_type=Vllm \
  --data-urlencode endpoint=http://127.0.0.1:8000 \
  --data-urlencode model=my-org/my-model
```

`retention.json` is the server's own versioned format. Deleting it while the
dashboard is stopped resets every model. `--demo` never writes it. See
[ADR-0005](./docs/adr/0005-cumulative-figures-are-retained-per-model.md) for
what is and is not counted.

### Dashboard pages and kiosk URLs

A configuration holds any number of named **pages** — separate arrangements of
panels, kept side by side rather than one being chosen permanently. They are
switched between from the tabs in the header and added from the **+** after the
last tab; tabs that do not fit the header move into an overflow menu rather than
pushing it out of shape. On a screen 640 px wide or less the header is only a
menu button, the page's name, the status dot and the time; the pages,
**Add page** and the page's own controls are in the menu, and the alarms or a
lost connection stand below the header. While a layout is being edited the header is the edit bar. The page in
view is renamed, moved and deleted from its **Page config**, beside *Edit
layout*. **Move left** and **Move right** swap it with the tab beside it and
store the new order at once; the page keeps its URL.

The **+** opens **New page**: a name, and what the page starts from — the
**Standard layout**, chosen already, or an empty page to fill from the palette. An
empty page says it has no panels and offers **Add panels**, which starts an edit
session with the palette open.
Enter alone makes a Standard page and opens it. A name typed here also becomes
the page's URL id, so `/pages/training` stays readable for good; a page named
later keeps the id it was born with. The Standard layout is the fixed dashboard from before 0.14,
in its reading order. The engine's identity runs across the top; under it are prefill and
decode throughput, latency, SLO goodput, requests, and cache with speculative
decoding beneath it; then the GPU row (utilization, temperature, power, clock);
then the host row (CPU, CPU cores, memory, disk I/O, network). Every panel
follows the page, and there is no log panel — the log viewer is off by default,
so place one yourself if you turned it on. Unless you name it, the page is called *Standard*
(*Standard 2*, *Standard 3* and so on if that name or its URL id is taken) and from then on is a page like any other, to
rearrange, rename or delete. Nothing else changes: existing pages stay as they
are, and a fresh install still opens on the default preset.

Each page has its own URL, built from a stable id plus a readable slug:

```
/pages/<id>            e.g. /pages/overview
/pages/<id>/<slug>     e.g. /pages/overview/wall-display
```

The id is fixed when the page is created and never changes again; the slug is
whatever the page is called now, and is omitted when it would only repeat the
id. The second example above is the page created as *Overview* and since
renamed to *Wall Display*.

**Only the id is matched** — the slug is decoration. Renaming a page rewrites
the slug and leaves the id alone, so a kiosk browser or a bookmark pointed at
the old URL still lands on the same page. Pointing a wall display at one page's
URL is what makes it come back to that page after a reboot with no interaction.

The root URL `/` pins no page. It opens on the page this browser last viewed,
remembered in the browser's local storage, or on the first page when there is
none or it has since been deleted. Moving a page to the front is how you choose
what a new browser opens on. The address bar stays at `/`. A `/pages/` URL
always wins over the remembered page, so a kiosk pointed at one shows that page
whatever else the browser opened.

Resetting is two-tiered, and both tiers ask for confirmation in place first:
deleting a single page from its Page config takes that page only, while
**Reset dashboard**, at the bottom of the same Page config, removes the stored document outright — which is the same `DELETE /api/dashboard` above, and
leaves the dashboard rendering its default preset. The dashboard always keeps at
least one page, so the last one cannot be deleted; resetting is the way to start
over.

### Configuring what a page shows

Panels do not each carry their own engine. A panel is created **following** the
page, and the page answers what it follows — which is what lets one saved
arrangement be correct on a laptop running a single engine and on a server
running four.

You choose that answer from **Page config**, beside *Edit layout* in the header:

| Choice | What following panels show |
| --- | --- |
| **Automatic** | Whatever the host is serving — the first running engine that reports metrics, otherwise the first running engine. What every page starts as, and what the shipped preset uses |
| **One model** | That engine, named by its endpoint, for as long as the page exists — a *Qwen page* that opens on Qwen for every colleague and every kiosk |
| **All models** | Every engine at once, combined: throughput and counters sum, latencies are weighted means, by requests or, for the inter-token latency, by generated tokens, so an engine that counts no requests (llama.cpp) still enters it. A panel rendering the combination says so, since a combined figure wearing one engine's name would misread |

Two things this is not:

- **Not part of an edit session.** Choosing what a page shows is a deliberate,
  named request like renaming a page, so it is written the moment you choose it
  — no *Save layout* required, and no need to open a session first.
- **Not binding on pinned panels.** A panel pinned to a specific engine goes on
  showing that engine whatever the page says. Pin one panel and leave the rest
  following, and a page shows a chosen engine beside the aggregate.

Per-engine things never aggregate: logs, engine identity, and anything pinned
address one engine by endpoint. An engine that has gone away is still offered as
a choice and marked as absent rather than hidden — hiding it is how a page
silently ends up showing something else — and a pinned panel whose engine is
gone keeps its slot and says the target is missing.

### Choosing how a panel is drawn

In edit mode, open a panel's settings with the button in its header or with a
double click on the panel. Each choice shows in the panel at once, and *Save
layout* stores it for everyone.

**Chart type** lists the types that the panel's data can fill, so not every panel
offers every type:

| Chart type | Offered where the panel has |
| --- | --- |
| Figure | One or more values, except CPU cores |
| Gauge | A full scale, such as a percentage or a power limit |
| Level | A full scale, or many cores |
| Line, Area, Columns | A history |
| Stacked | Parts that add up, such as memory or read and write |
| Heatmap, Cells | Many cores |
| Table | Any value |

The Engine, All engines, GPU events, Expert activity, Inference requests and Logs
panels have one look and offer no chart type.

A panel that is too small for the chosen type shows a denser one, and its settings
say so. The panel goes back to your choice when you enlarge it.

**Series** picks which of the panel's values it shows, for example TTFT alone on
the Latency panel.

**Shorten token totals** writes the panel's totals as `4.6M`. While it is off, a
total such as Generated is written in full, `4,598,242`, wherever the panel can hold
it, so you see it count. A figure gets smaller for the full number. A panel that is
too small for it shows `4.6M`, and its settings say so. Only panels with a token
total offer this: the two throughput panels, Cache and Speculative decoding.

**Limits** are built in and cannot be changed:

| Value | Warning at | Critical at |
| --- | --- | --- |
| GPU temperature | 70 °C | 85 °C |
| GPU power | 80 % of its limit | 95 % of its limit |
| CPU utilization | 80 % | 95 % |
| Memory in use | 90 % | 95 % |
| KV cache | 70 % | 90 % |
| Swapped requests | none | 1 request |

A value that stays at or above a limit for two seconds colours its panel and
appears in the header, until it is below the limit again. The dashboard sends no
notifications.

### Choosing colors

**Colors**, the palette button in the header or the phone's menu, sets the colors of
the whole dashboard. Pick a preset, or pick colors of your own for the background,
the accent and each of the eight series colors, as hex or in your browser's color
picker. Everything shows on the page at once, and you can go to another page to see it
there. Nothing is stored until **Save colors**, and then it is stored for everyone.
**Discard** or Escape puts back what was there, and
asks first if you made colors of your own.

**One series** can have a color of its own. Choose *Edit layout*, open the settings of
its panel and press the color beside its name. The color holds in this panel only,
until you press **Use everywhere**. **Reset** goes back one step: from this panel's
color to the one used everywhere, and from there to the preset's. *Save layout* stores
it. A series keeps its own color when you pick another preset.

A color that would be hard to read is drawn darker by Day or lighter by Night, and the
settings say so. The amber and red of a crossed limit cannot be changed.

As with every save, the last one wins, for the whole dashboard. If two browsers have it
open, reload before you save in the second one, or it puts back what it loaded.

The presets are Classic, Terra, Dusk, Linen, Garden, Harbor, Slate and three pairs of
[Catppuccin](https://catppuccin.com) flavors. Classic is the default and the plain one:
neutral grays with green in the lead. A preset has a Day and a Night side. With
Catppuccin, Day is Latte, and you pick Frappé, Macchiato or Mocha for Night.

### Rotating between engines

A wall display nobody is standing at can cycle through the engines on its own.
The rotation control, beside *Page config* in the header, offers off, 3 s, 5 s,
10 s and 20 s. While it runs, every following engine panel on the page steps
through **all models**, then each running engine in turn, then all models again.
A bar in the control counts down to the next step, and each
panel names the engine (or *All models*) it is showing.

- **Per browser, not per instance.** The setting lives in this browser's storage:
  set it once on a kiosk and it survives reloads and reboots, on every page that
  browser opens. It is never written to the dashboard configuration, so nobody
  else's screen starts moving.
- **Off by default**, and only offered while two or more engines are running.
  Engines that start or stop are picked up on the next step.
- **Only following engine panels move.** Pinned panels, GPU panels and host
  panels stay where they are. Rotation overrides the page's model selection
  while it runs, starting from whatever the page shows; turning it off returns
  the page to it.
- **Alarms cover every running engine** while it runs. Each one names its engine,
  whichever engine the page shows at that moment.
- **It pauses while you edit a layout** and starts a fresh countdown after
  *Save layout* or *Discard*.

### Public dashboard

The public dashboard is a second dashboard that you can show to anyone. Visitors
look at it on a port of its own and cannot change it. It is off until you give it
a port:

```bash
spark-dashboard --public-port 3001
```

For the service, set `SPARK_DASHBOARD_PUBLIC_PORT=3001` in
`/etc/spark-dashboard/config.env` and restart it. For containers, see
[docker.md](./deploy/docker/docker.md#public-dashboard).

**You edit it from the private dashboard**, which is the one on `--port`. The globe in
its header, or *Public dashboard* in the menu on a phone, opens the public one under
`/public`. A banner there says which dashboard you are on, and links to the public
address and back. The public dashboard has pages, panels and colors of its own, and
starts with the default page. Visitors see what you save the next time they load the
page.

**Visitors can** open its pages, go to the panel behind an alarm, and set the
theme, the engine rotation, the latency statistic and the SLO targets for their own
browser. **They cannot** change or save anything on the server, open the private
dashboard, read engine logs or reset figures.

**Forward only the public port to the outside, never `--port`.** The private
dashboard has no login, so anyone who reaches its port can edit both. If the host
itself can be reached from the internet, also bind the private dashboard to an address
that visitors cannot reach, for example `--bind 127.0.0.1`.

**Put a reverse proxy or a tunnel in front of the public port, for TLS and for rate
limiting.** The dashboard speaks plain HTTP. The public port holds at most 256
connections open and lets at most 100 visitors watch at once, so that a crowd there
does not stop the private dashboard. It limits no rate and does not tell visitors
apart, so without a limit per address one client can take every place. The proxy
needs no rules for paths, because the port serves the public dashboard alone. It must
pass WebSockets and the browser's `Host` header through unchanged (nginx:
`proxy_set_header Host $host;`).

**Visitors can read more than you show them.** Their browser receives the figures of
every GPU and engine on the host, now and for the last 15 minutes, whichever panels
you placed. Anyone can read these with the browser's developer tools:

| Visitors receive | They do not receive |
| --- | --- |
| GPU and CPU names, and every hardware figure | The host name |
| An alias for each engine's address, from which the address can be worked out (see below) | The address itself |
| The device name of the disk (`nvme0n1`) and the network interface (`eth0`) | A disk or interface name that holds a path, a host or a hardware address |
| Each engine's type, status, device, and whether it runs in Docker | Error messages, process ids and container ids |
| The names of the models it serves, private ones too, and what is known of their weights | The directories and registries the models are in, but for a relative directory of two parts (`models/my-model`), which looks like a repo |
| Every engine figure, and when each recent request ran and how fast | Prompts, answers and logs |
| The pages and panels of the public dashboard, and the version of Spark Dashboard | The pages and panels of the private dashboard |

An engine is named by its model and type. Two with the same of both also show an
alias such as `engine-9c136dfa`, which is always in the data in place of the
address. The alias keeps the address off the page and out of the feed, and does not
keep it secret: someone who wants to can work out a LAN address and its port from it.
The model logos come from Hugging Face, so a visitor's browser loads them from there.

[ADR-0010](./docs/adr/0010-the-public-dashboard-has-its-own-port.md) says why it is
a port and not a page or a login.

### Demo mode (`--demo`)

`--demo` (or `SPARK_DASHBOARD_DEMO=1`) runs the dashboard on simulated data
only, for demos, screenshots and recordings on any machine: two simulated GPUs
(or `--simulate-gpus N`), a vLLM serving `Qwen/Qwen3-32B` with every metric
panel filled, an Ollama with two models loaded, and simulated CPU (per core),
memory, disk and network. Nothing is read from the host: NVML and engine
detection are off, and `--engine`/`--engine-url` are ignored. The values move
smoothly but are a pure function of the time since start, and the clock starts
at 2026-01-01 12:00 UTC, so every run looks the same. The demo clock restarts at 12:00 on every server
start, so reload an open tab after restarting. The models are still looked up on
Hugging Face, so their official names and logos need internet access.

```bash
spark-dashboard --demo --port 3001 --state-dir "$(mktemp -d)"
```

### Log viewer (`--enable-log-viewer`, Linux only, opt-in)

`--enable-log-viewer` (or the `SPARK_DASHBOARD_ENABLE_LOG_VIEWER=1` env var)
registers an extra `/ws/logs` WebSocket endpoint that streams the tracked
engine container's Docker logs directly to the dashboard, using the bollard
Docker API (no `docker` CLI or shell required — works in distroless images).

- **Off by default.** Nothing is exposed unless the flag is passed.
- **`/ws/logs` is unauthenticated.** The dashboard binds `0.0.0.0` by default
  and the WebSocket has no auth layer, so anyone who can reach the port can
  read the stream.
- **Engine logs can contain sensitive data.** Inference-engine logs commonly
  include prompts, request payloads, and API keys passed on the command line.
  Treat the endpoint as equivalent to `docker logs` access.
- **Recommendation: only enable on trusted networks.** Put the dashboard behind
  a reverse proxy with auth, bind to `127.0.0.1`/`--bind 127.0.0.1`, or
  restrict the port with a firewall. Do not enable on a public-facing host.
  A reverse proxy must pass the browser's `Host` header through unchanged
  (nginx: `proxy_set_header Host $host;`), because `/ws` and `/ws/logs` refuse
  a WebSocket whose `Origin` does not match `Host`.

Logs are a **panel**, added from the palette and bound to an engine like any
other engine panel — following the page's selection, or pinned to one engine so
two log panels can watch two engines side by side. The default preset places
none; add one when you want it. (Before 0.14.0 this was a fixed drawer at the
bottom of the page that followed the selected engine tab.)

The panel passes its resolved engine's endpoint as `/ws/logs?engine=<endpoint>`,
which is validated against the tracked engine state — only containers the
dashboard knows as engines can be streamed. Per container, one background Docker
log stream fans out to every panel watching it (same pattern as metrics) and
stops when the last viewer disconnects. stdout and stderr are line-buffered so
split frames don't produce partial lines.

## Development

### Prerequisites

- **Local machine** (macOS or Linux): Node.js 22.22.2+, 24.15+ or 26+, npm, rsync, ssh
- **Remote host**: Linux + NVIDIA drivers, Rust 1.95+, SSH access with key-based auth (no password prompts)
- Optional: `brew install fswatch` for instant file-change detection (the
  watcher falls back to 2s polling without it)

### Running the dev environment

```bash
./dev/dev.sh
```

The script handles everything:

1. **Builds** the frontend bundle locally (`npm run build`), for the backend to embed
2. **Syncs** the full project to the remote host via rsync
3. **Builds** the Rust backend on the remote host (`cargo build --release`)
4. **Starts** the backend on the remote host (port 3000)
5. **Starts** the Vite dev server locally (port 5173)
6. **Watches** `src/` and `Cargo.toml` for Rust changes — auto-syncs and rebuilds on the remote host

| What you edit                        | What happens                                                             |
| ------------------------------------ | ------------------------------------------------------------------------ |
| Frontend files (`frontend/src/`)     | Vite hot-reloads instantly in the browser                                |
| Backend files (`src/`, `Cargo.toml`) | Auto-detected → rsync to remote host → rebuild → restart (~compile time) |

Useful while `dev.sh` is running:

```bash
# Watch backend logs in another terminal
ssh "${DEPLOY_USER}@${DEPLOY_HOST}" tail -f /tmp/spark-dashboard.log

# Press Ctrl+C in the dev.sh terminal to stop everything (cleans up the remote process too)
```

### How the proxy works

By default, Vite proxies `/ws` and `/api` to `localhost:3000` — this works out
of the box with any SSH tunnel that maps the remote host's port 3000 to your
local machine.

```
Browser → localhost:5173/ws  → Vite proxy → localhost:3000/ws (forwarded to remote)
Browser → localhost:5173/api → Vite proxy → localhost:3000/api (forwarded to remote)
```

To connect directly over the network instead, set in `.env`:

```bash
VITE_BACKEND_URL=http://${DEPLOY_HOST}:3000
```

The frontend connects to the WebSocket using `window.location.host`, so the
proxy is transparent — no code changes between dev and production.

## Releases

Releases are cut from `main` via [release-please](https://github.com/googleapis/release-please) —
conventional commits drive the version bump, merging the release PR tags
`spark-dashboard-vX.Y.Z` and triggers `cargo publish` to crates.io and the
container image build to GHCR. `main` always reflects the latest stable version;
see [CHANGELOG.md](./CHANGELOG.md) for release notes.

## Testing

```bash
# Frontend (jsdom)
cd frontend && npm test

# Frontend layout-dependent specs (headless chromium)
cd frontend && npx playwright install chromium && npm run test:browser

# Backend (on Linux)
cargo test
```

Backend tests include platform-aware stubs — GPU and memory tests validate
real NVML/procfs parsing on Linux, with compile-time stubs on other platforms.

## Project Structure

```
├── src/
│   ├── main.rs                 CLI args, task spawning, server startup
│   ├── server.rs               Axum router, API, static file serving
│   ├── ws.rs                   WebSocket handler
│   ├── feed.rs                 Snapshot broadcast + 15 min history
│   ├── config_store.rs         Saved dashboard documents
│   ├── public/                 Public dashboard: its router, and what visitors get of a snapshot
│   ├── logs.rs                 Container log streaming (opt-in)
│   ├── cli/                    `service` and `healthcheck` subcommands
│   ├── metrics/
│   │   ├── mod.rs              MetricsSnapshot, collector loop
│   │   ├── gpu.rs              NVML GPU metrics + event detection
│   │   ├── cpu.rs              CPU aggregate + per-core
│   │   ├── memory.rs           System RAM + GPU VRAM + unified-memory detection
│   │   ├── disk.rs             Disk I/O rates
│   │   ├── network.rs          Network I/O rates
│   │   ├── gpu_sim.rs          Simulated GPUs (`--simulate-gpus`)
│   │   └── demo.rs             Simulated host metrics (`--demo`)
│   └── engines/
│       ├── mod.rs              Engine trait, state machine, collector
│       ├── detector.rs         Process scan + Docker discovery
│       ├── vllm.rs             vLLM adapter (Prometheus parsing)
│       ├── sglang.rs           SGLang adapter (Prometheus parsing)
│       ├── llamacpp.rs         llama.cpp adapter (Prometheus parsing)
│       ├── infernix.rs         infernix adapter (Prometheus parsing)
│       ├── hibana.rs           Hibana adapter (Prometheus parsing)
│       ├── basalt.rs           Basalt adapter (Prometheus + stats document)
│       ├── trtllm.rs           TensorRT-LLM adapter (Prometheus parsing)
│       ├── tensorfold.rs       TensorFold adapter (Prometheus parsing)
│       ├── dgpp.rs             DGPP adapter (Prometheus parsing)
│       ├── ollama.rs           Ollama adapter (status + loaded models)
│       ├── demo.rs             Simulated engines (`--demo`)
│       ├── retention.rs        Per-model retention
│       └── prometheus.rs       Prometheus text-format parser
├── frontend/
│   └── src/
│       ├── hooks/              useMetrics, metrics store, configuration
│       ├── components/
│       │   ├── grid/           GridPage, edit bar, palette, page and panel settings
│       │   │   ├── forms/      Forms of current values: figure, gauge, level, cells, table
│       │   │   └── panels/     DescribedPanel, the bespoke panels, panel layout
│       │   ├── pages/          Header page tabs, mobile page list, New page dialog
│       │   ├── engines/        Latency statistic, SLO targets, retention reset
│       │   └── charts/         Every form with a time axis
│       ├── types/              TypeScript type definitions
│       └── lib/
│           ├── dashboard/      Panel descriptions, chart types, limits, schema, preset, grid
│           └── …               Metrics history, formatting, limit values
├── deploy/                     Deployment & install artifacts, by type
│   ├── docker/                 Container install
│   │   ├── Dockerfile          Multi-stage container build
│   │   ├── docker-compose.yml  Host-network compose (+ bridge override)
│   │   ├── .env.docker.example Compose configuration template
│   │   └── docker.md           Container deployment guide
│   └── host/                   Cargo + systemd source install
│       ├── install.sh          Source-build + systemd installer
│       ├── systemd/            spark-dashboard.service unit
│       └── config.env.example  /etc/spark-dashboard/config.env template
├── dev/
│   ├── dev.sh                  Dev loop (local frontend + remote backend)
│   ├── docker-dev.sh           Containerized build/deploy harness
│   ├── record-demo.sh          Records the README demo GIF
│   ├── demo-load.sh            Chat load against running engines
│   ├── vllm-multi/             Three-instance vLLM test rig
│   ├── .env.example            Dev configuration template
│   └── README.md               Operator docs
├── docs/
│   ├── adr/                    Architecture decision records
│   ├── engines/                Notes on engines' routes and metrics
│   └── agents/                 Agent-facing workflow docs
├── CONTEXT.md                  Domain glossary, and what is out of scope
├── DESIGN.md                   Visual authority for the frontend
├── PRODUCT.md                  Who the dashboard is for, and its principles
├── LICENSE                     MIT
├── CONTRIBUTING.md
└── Cargo.toml
```

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

MIT — see [LICENSE](./LICENSE).

The Catppuccin presets use the [Catppuccin palette](https://github.com/catppuccin/palette),
also MIT: [its license](./frontend/public/licenses/catppuccin-mit.txt). The map of
the Expert activity panel comes from the dashboard of
[Basalt](https://github.com/jesdga95/basalt), also MIT:
[its license](./frontend/public/licenses/basalt-mit.txt).
