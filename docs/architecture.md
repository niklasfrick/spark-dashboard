# Architecture

A Rust backend collects GPU, CPU, memory, disk and network metrics and polls the
inference engines. It streams both over WebSocket to a React frontend, which it also
serves.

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

## Backend

Two independent Tokio tasks run in parallel. One collects hardware metrics (NVML,
sysinfo, procfs), and one detects and polls engines. Both run every `--poll-interval`,
500 ms by default.

Each snapshot goes out to all connected WebSocket clients and is kept for 15 minutes. A
client that connects to `/ws?since=<ms>` first gets the kept snapshots stamped after
`since`, as one gzipped JSON array, so it can open its charts on that history.

`/healthz` answers `ok` while the HTTP server is up. It says nothing about engines or
GPUs.

## Frontend

The frontend is React 19 and TypeScript, styled with Tailwind CSS 4 and built with Vite
8. In production it is embedded in the binary via `rust-embed`. In development, Vite
serves it locally and [proxies API and WebSocket
traffic](../dev/README.md#how-the-proxy-works) to the remote backend.

## Further reading

- [ADRs](./adr/): the decisions behind the grid, the stored document, retention, colors
  and the public dashboard
- [`CONTEXT.md`](../CONTEXT.md): the vocabulary that the code and the docs share
- [`DESIGN.md`](../DESIGN.md): the visual authority for the frontend

## Project structure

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
│           ├── color/          Color presets, and the tokens made from them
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
│   ├── README.md               Index of the documentation
│   ├── *.md                    Installation, configuration, usage and reference pages
│   ├── adr/                    Architecture decision records
│   ├── engines/                What each engine needs and reports, and notes on its routes
│   └── agents/                 Agent-facing workflow docs
├── CONTEXT.md                  Domain glossary, and what is out of scope
├── DESIGN.md                   Visual authority for the frontend
├── PRODUCT.md                  Who the dashboard is for, and its principles
├── LICENSE                     MIT
├── CONTRIBUTING.md
└── Cargo.toml
```
