<p align="center">
  <img src="./frontend/public/logo.svg" alt="" width="128">
</p>

<h1 align="center">Spark Dashboard</h1>

<p align="center">
  Real-time hardware and LLM inference monitoring for Linux hosts with NVIDIA GPUs.
</p>

<p align="center">
  <a href="https://github.com/niklasfrick/spark-dashboard/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/niklasfrick/spark-dashboard/ci.yml?branch=main&amp;label=CI" alt="CI status"></a>
  <a href="https://crates.io/crates/spark-dashboard"><img src="https://img.shields.io/crates/v/spark-dashboard" alt="Version on crates.io"></a>
  <a href="https://github.com/niklasfrick/spark-dashboard/pkgs/container/spark-dashboard"><img src="https://img.shields.io/badge/ghcr.io-container_image-2496ED?logo=docker&amp;logoColor=white" alt="Container image on GHCR"></a>
  <a href="./Cargo.toml"><img src="https://img.shields.io/crates/msrv/spark-dashboard" alt="Minimum supported Rust version"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/crates/l/spark-dashboard" alt="License"></a>
</p>

![Spark Dashboard](./docs/spark-dashboard-demo.gif)

Spark Dashboard shows what the GPUs, the host and the inference engines on a machine are
doing right now, on one page that you arrange. One Rust binary samples the hardware, finds
the engines by itself and serves the web interface. It is developed and tested on the
NVIDIA DGX Spark and works on any Linux host with NVIDIA drivers: workstations, DGX boxes
and cloud VMs.

## Features

- **Hardware at a glance.** GPU utilization, temperature, power, clocks and memory, next to
  CPU, RAM, disk and network, sampled every 500 ms.
- **Engine metrics.** Tokens per second, time to first token, latency percentiles, queue,
  KV cache and speculative decoding.
- **Automatic discovery.** Engines in processes and in containers show up without
  configuration, any number of them side by side.
- **A layout of your own.** Drag, resize and add panels, pick a chart type for each, and
  keep them on pages that the server saves.
- **Wall displays.** Every page has a stable URL, and a browser can rotate through the
  engines on its own.
- **History that lasts.** Charts open with the last 15 minutes, and the totals and latencies
  of each model survive restarts.
- **Built-in alarms.** The header names every panel on the page that is above its limit.
- **Day and Night themes.** Ten color presets, or colors of your own.
- **A public dashboard.** An optional view-only dashboard on a separate port, to show to
  anyone.

[Dashboard](./docs/dashboard.md) describes each of these in full.

## Supported engines

| Engine | Reports | Needs on the engine's side |
| --- | --- | --- |
| <img src="./frontend/public/icons/vllm.svg" alt="" width="24" align="center">&nbsp;[vLLM](./docs/engines/README.md#vllm) | Throughput, latency, requests, KV and prefix cache | Nothing |
| <img src="./frontend/public/icons/sglang.svg" alt="" width="24" align="center">&nbsp;[SGLang](./docs/engines/README.md#sglang) | Throughput, latency, requests, KV and prefix cache | `--enable-metrics` |
| <img src="./frontend/public/icons/llamacpp.svg" alt="" width="24" align="center">&nbsp;[llama.cpp](./docs/engines/README.md#llamacpp) | Throughput, requests, mean inter-token latency | `--metrics` |
| <img src="./frontend/public/icons/tensorrt-llm.svg" alt="" width="24" align="center">&nbsp;[TensorRT&#8209;LLM](./docs/engines/README.md#tensorrt-llm) | Throughput, latency, prefix cache, and from 1.4.0rc5 requests and KV cache | In its `--config` YAML: `return_perf_metrics: true`, `enable_iter_perf_stats: true` |
| <img src="./frontend/public/icons/infernix.svg" alt="" width="24" align="center">&nbsp;[infernix](./docs/engines/README.md#infernix) | Throughput, latency, requests, KV and prefix cache | Nothing |
| <img src="./frontend/public/icons/hibana.svg" alt="" width="24" align="center">&nbsp;[Hibana](./docs/engines/README.md#hibana) | Throughput, requests, time to first token | Nothing |
| <img src="./frontend/public/icons/basalt.svg" alt="" width="24" align="center">&nbsp;[Basalt](./docs/engines/README.md#basalt) | Throughput, latency, requests, prefix cache, a map of a model's experts | Nothing |
| <img src="./frontend/public/icons/tensorfold.svg" alt="" width="24" align="center">&nbsp;[TensorFold](./docs/engines/README.md#tensorfold) | Throughput, latency, requests, KV cache | Nothing |
| <img src="./frontend/public/icons/dgpp.svg" alt="" width="24" align="center">&nbsp;[DGPP](./docs/engines/README.md#dgpp) | Throughput, latency, requests, KV cache | Nothing |
| <img src="./frontend/public/icons/nemochonk.svg" alt="" width="24" align="center">&nbsp;[NemoChonk](./docs/engines/README.md#nemochonk) | Throughput, requests, KV and prefix cache, speculative decoding | Nothing; latency is not reported |
| <img src="./frontend/public/icons/ollama.svg" alt="" width="24" align="center">&nbsp;[Ollama](./docs/engines/README.md#ollama) | Status and loaded models only. It exposes no metrics | Nothing |

An engine started with an API key needs the dashboard to have
[that key](./docs/configuration.md#engine-api-keys) too.

## Quick start

**The dashboard listens on all interfaces (`0.0.0.0`) and has no login.** Anyone who
reaches its port can see and edit it. To keep it on the host itself, set
`SPARK_DASHBOARD_BIND=127.0.0.1` in
[the service configuration](./docs/configuration.md#configuring-the-service), or add
`-e SPARK_DASHBOARD_BIND=127.0.0.1` to `docker run` before the image name.

### Install as a service

You need a Linux host with NVIDIA drivers and Rust 1.95 or newer. Run this as your normal
user:

```bash
cargo install spark-dashboard
sudo ~/.cargo/bin/spark-dashboard service install
systemctl status spark-dashboard
```

Open `http://<host>:3000`. The first page shows the GPU, the host and the engines that are
running. [Installation](./docs/installation.md) covers upgrades, uninstalling and building
from a checkout.

### Run with Docker

You need the
[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html):

```bash
docker run --rm --gpus all --pid=host --network host \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v spark-dashboard-state:/var/lib/spark-dashboard \
  --group-add "$(getent group docker | cut -d: -f3)" \
  ghcr.io/niklasfrick/spark-dashboard:latest
```

- Without `--group-add`, or with a wrong group id, engines in containers do not appear.
- The named volume keeps your saved dashboards when the container is replaced.

Open `http://<host>:3000`. [docker.md](./deploy/docker/docker.md) covers Compose, bridge
networking and troubleshooting.

### Try it without a GPU

Demo mode simulates two GPUs, a vLLM and an Ollama. It needs no NVIDIA hardware:

```bash
docker run --rm -p 127.0.0.1:3001:3000 ghcr.io/niklasfrick/spark-dashboard:latest --demo
```

Or with the installed binary:

```bash
~/.cargo/bin/spark-dashboard --demo --bind 127.0.0.1 --port 3001 --state-dir "$(mktemp -d)"
```

Open `http://localhost:3001`. You see the dashboard from the recording above, with moving
values.

## Documentation

| Page | What it covers |
| --- | --- |
| [Installation](./docs/installation.md) | Service, checkout, Docker, upgrade, uninstall |
| [Configuration](./docs/configuration.md) | Options, environment variables, GPU selection, engine keys |
| [Engines](./docs/engines/README.md) | How detection works, and what each engine needs and reports |
| [Dashboard](./docs/dashboard.md) | Panels, pages, kiosk URLs, chart types, colors |
| [Public dashboard](./docs/public-dashboard.md) | A view-only dashboard for visitors, and what they can read |
| [Log viewer](./docs/log-viewer.md) | Container logs in a panel, off by default |
| [Architecture](./docs/architecture.md) | How the parts fit together, and the source tree |

The [documentation index](./docs/README.md) lists the rest.

## Contributing

Bug reports and focused pull requests are welcome. [CONTRIBUTING.md](./CONTRIBUTING.md) says
how to set up, test and submit a change.

## License

MIT, see [LICENSE](./LICENSE).

The Catppuccin presets use the [Catppuccin palette](https://github.com/catppuccin/palette),
also MIT: [its license](./frontend/public/licenses/catppuccin-mit.txt). The map of the
Expert activity panel comes from the dashboard of
[Basalt](https://github.com/jesdga95/basalt), also MIT:
[its license](./frontend/public/licenses/basalt-mit.txt).
