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

The dashboard is now served on port 3000. See [Installation](./docs/installation.md)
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
  is unknown or fails to load (see [Model names and logos](./docs/dashboard.md#model-names-and-logos))

**Dashboard** (arranged by you, stored on the server)

Every metric is a panel you place, and a page is whatever set of panels you choose to
put on it. See [Dashboard](./docs/dashboard.md) for pages, chart types, colors and engine
rotation.

## Documentation

The [documentation index](./docs/README.md) lists every page: installation, configuration,
engines, the public dashboard, the log viewer, the API and the architecture.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

MIT — see [LICENSE](./LICENSE).

The Catppuccin presets use the [Catppuccin palette](https://github.com/catppuccin/palette),
also MIT: [its license](./frontend/public/licenses/catppuccin-mit.txt). The map of
the Expert activity panel comes from the dashboard of
[Basalt](https://github.com/jesdga95/basalt), also MIT:
[its license](./frontend/public/licenses/basalt-mit.txt).
