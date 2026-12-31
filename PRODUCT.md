# Product

<!-- impeccable:product-schema 1 -->

Drafted without an interview, from `README.md` and `CONTEXT.md`. A line marked **Assumption** is not in either file and needs the maintainer's confirmation.

## Platform

web

## Users

The **operator**: the person running the dashboard on their own machine. There are no accounts, roles or per-user state, and everyone who opens an instance sees the same thing.

The **visitor**: someone the operator shows the public dashboard to. They look at it on a port of its own and change nothing.

They want to know what the hardware and the inference engines on a Linux host with NVIDIA GPUs are doing right now.

- **Assumption:** they glance at it from across a desk, often on a second monitor for hours, then lean in to read exact figures and trends.
- A wall display nobody stands at is a supported case: a browser can stay on one page's URL and rotate through the engines.
- A phone is supported for reading and light editing, which includes the order of its own column. Resizing panels and placing them on the grid are for a wider screen.

## Product Purpose

A live observability tool for a DGX Spark host. It is developed and tested on the NVIDIA DGX Spark and works on any Linux host with NVIDIA drivers. A Rust backend samples the hardware and polls the engines, then streams snapshots to an embedded React frontend.

**Assumption:** it succeeds when one look answers whether the GPU, the memory and the engines are healthy.

## Positioning

Hardware and engine metrics in one view the operator arranges. Every metric is a panel, a page is whatever set of panels the operator chose, and the server keeps the arrangement. Engines are discovered by process scan and the Docker API, and each engine declares which metrics it reports.

## Operating Context

- Hardware is sampled every 500 ms by default, and engines are polled at the same interval.
- The server keeps 15 minutes of history, so a page opens with its charts filled. A panel covers 5, 10 or 15 minutes.
- Pages are named, each has its own URL, and header tabs switch between them.
- A page fills the desktop viewport without scrolling. At 640 px or less it becomes one scrolling column.
- Panels move only in edit mode, which ends with **Save layout** or **Discard**. Live motion freezes during it. On a phone a panel moves up or down the column, and no desktop shows that order.
- Demo mode (`--demo`) shows simulated GPUs, engines and host metrics.

## Capabilities and Constraints

- Hardware: GPU utilization, temperature, power, clock, fan, PCIe, memory and events. CPU in total and per core, memory, disk and network.
- Engines: throughput, latency, queue, requests, batch size, KV and prefix cache, and SLO goodput, for vLLM, SGLang, llama.cpp, infernix, Hibana, Basalt, TensorRT-LLM, TensorFold and DGPP. Ollama reports only its status and loaded models.
- A panel sits on a 12-column grid with a hard row cap and binds to a GPU, an engine, or `follow`, which is the page's selection.
- Memory is one unified pool on hosts such as the DGX Spark and is split into CPU and GPU memory on discrete-GPU hosts.
- Panel type ids and page ids are persisted. The configuration is one document, with a second for the public dashboard, and the last write wins.
- Out of scope: alerting, per-panel thresholds, cost accounting, per-user layouts, import and export, hand-authored phone layouts beyond the order of the column, and flip cards that hide a chart.
- The operator chooses a panel's chart type and which of its series it shows. A panel offers only the chart types its data can fill, and ADR-0006 says why.

Use the terms in `CONTEXT.md`. In particular, say **panel**, not card, widget or tile, and **engine**, not server or model.

## Brand Commitments

- The name is Spark Dashboard.
- The logo is a trace whose last reading is a spark. `DESIGN.md` shows which drawing goes where.
- `DESIGN.md` is the authority on the look, in a Day and a Night theme.

## Evidence on Hand

- `docs/spark-dashboard-demo.gif` and `.mp4` show the interface on simulated data.
- `--demo` supplies repeatable simulated data. It moves more smoothly than a real host does, so judge noisy traces on real recordings.
- There are no testimonials, user studies or usage figures. Do not invent any.

## Product Principles

1. **Glance first.** Every metric and its trend stay visible together, and nothing important waits behind a click.
2. **The operator arranges it.** Different panels, sizes and pages are configuration, not code.
3. **Say what is missing.** An absent target keeps its slot and is named. An unreported metric reads "not reported", never zero.
4. **Never substitute silently.** A combined figure says it is combined, and a pinned panel never shows another engine.
5. **Unattended use counts.** A page returns to the same state after a restart, without anyone touching it.

## Accessibility & Inclusion

`DESIGN.md` sets the rules: text contrast of at least 4.5:1, no text under 12 px, and status never shown by colour alone. No outside standard is recorded.
