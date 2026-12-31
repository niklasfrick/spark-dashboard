# Engines

Spark Dashboard finds the inference engines on a host and polls each one over its own
API. This page says how it finds them, and what each engine needs and reports.

| Engine | `--engine` type | Default port | Metrics |
| --- | --- | --- | --- |
| [vLLM](#vllm) | `vllm` | 8000 | On by default |
| [SGLang](#sglang) | `sglang` | 30000 | Start it with `--enable-metrics` |
| [llama.cpp](#llamacpp) | `llamacpp`, `llama.cpp` or `llama-cpp` | 9931, or 8080 before v0.7.0 | Start it with `--metrics` |
| [infernix](#infernix) | `infernix` | 8080 | Always on |
| [Hibana](#hibana) | `hibana` | One per target, from 30001 | Always on |
| [Basalt](#basalt) | `basalt` | 8080 | Always on |
| [TensorRT-LLM](#tensorrt-llm) | `tensorrt-llm`, `trtllm`, `trt-llm` or `tensorrtllm` | 8000 | Set `return_perf_metrics: true` in its `--config` YAML |
| [TensorFold](#tensorfold) | `tensorfold` | 8080 | Always on |
| [DGPP](#dgpp) | `dgpp` | 8080 | Always on |
| [NemoChonk](#nemochonk) | `nemochonk` | 8888 | Always on |
| [Ollama](#ollama) | `ollama` | 11434 | None. It shows status and loaded models only |

A figure that an engine does not report reads "not reported" in its panel, never zero or
a stand-in value. [ADR-0004](../adr/0004-engines-declare-what-they-report.md) says why.
Request slots come from Basalt, TensorRT-LLM, TensorFold and DGPP only, and expert
placement and activity from Basalt only. [Demo mode](../configuration.md#demo-mode)
simulates vLLM and Ollama, and no other engine.

## How detection works

Detection needs no configuration. The dashboard scans the host's processes and asks the
Docker API for containers. A container that only has an engine's name, such as a proxy or
a log viewer, counts once an engine process runs in it. The dashboard then confirms each
candidate through the engine's own API.

When detection does not find an engine, name it with `--engine <type>` and
`--engine-url http://<host>:<port>`. See [Engines given by
hand](../configuration.md#engines-given-by-hand). An engine that requires a key needs
[an API key](../configuration.md#engine-api-keys) as well.

Each engine is identified by its endpoint. Saved panel bindings, SLO settings, history
and per-endpoint API keys belong to that endpoint.

### Engines in containers

A containerized engine is probed in this order:

1. On the host network, if the container uses it.
2. On the host port that publishes the engine's listening port, then on any other port
   the container publishes.
3. On the container's own IP, on a bridge or Compose network.

The third step works when the dashboard runs natively or with host networking, which is
the default Compose setup.

**A dashboard in a bridge-networked container** reaches neither a container's IP on
another network nor a port published on the host's localhost. Do one of these:

- Publish the engine's port and point `--engine-url` at
  `http://host.docker.internal:<port>`.
- Attach the dashboard to the engine's network.

Do not do both. The engine would then show up twice, once at your URL and once at the
container IP it was discovered on. See [Networking
modes](../../deploy/docker/docker.md#networking-modes).

**A container IP is not a stable identity.** Docker may give the container another one
after `docker compose down` and `up`, a daemon restart or a reboot. The dashboard then
sees a new engine, and everything saved for the old endpoint stays with the old one. For
a stable endpoint, publish the port, or pin the container's address on its network
(`ipv4_address` in Compose).

A container that is found but does not answer is logged once at `info`, with the
endpoints that were tried and its network mode.

## vLLM

| | |
| --- | --- |
| Found as | A process running `vllm serve` or `python -m vllm.entrypoints.openai.api_server`, or a container whose image or command names vLLM |
| Confirmed by | `/health` |
| Port | `--port`, else 8000 |
| Reports | Throughput, running and queued requests, request total, batch size, preemptions, queue time, KV cache, prefix cache, speculative decoding, and all four latencies (TTFT, inter-token, time per output token, end-to-end) with percentiles and SLO goodput |
| Not reported | Request slots, expert placement, expert activity |
| API key | If started with `--api-key` |

## SGLang

| | |
| --- | --- |
| Found as | A process running `sglang serve` or `python -m sglang.launch_server`, or a container whose image or command names SGLang |
| Confirmed by | Its own `/model_info` and `/ready` |
| Port | `--port`, else 30000 |
| Needs | `--enable-metrics` |
| Reports | The metric groups its version exposes: throughput, running and queued requests, request total, queue time, KV cache, prefix cache, speculative decoding, and TTFT, inter-token and end-to-end latency with percentiles and SLO goodput |
| Not reported | Time per output token, batch size, preemptions, request slots, expert placement, expert activity |
| API key | If started with `--api-key` |

- **Without `--enable-metrics`** the dashboard still shows the engine's status, model
  and GPU. Every metric panel names the flag instead of guessing.
- **Speculative decoding.** Acceptance rate and length are gauges in SGLang, so vLLM's
  draft and accepted token counters stay "not reported".
- **Decode rate.** SGLang counts a request's tokens only when the request finishes. The
  live decode rate is therefore SGLang's own `sglang:gen_throughput` gauge.
- **Average decode rate and both prompt rates** are read as requests finish, over the
  time those requests ran. The live prompt rate stays at 0 until the first one finishes.

## llama.cpp

| | |
| --- | --- |
| Found as | A process or a container running `llama-server` |
| Confirmed by | Its own API |
| Port | `--port` or `LLAMA_ARG_PORT`, else 9931 from llama.cpp v0.7.0, and 8080 on earlier releases and in the official Docker image. If the dashboard cannot read which, it tries both |
| Needs | `--metrics` |
| Reports | Throughput, running and queued requests, mean inter-token latency, speculative decoding |
| Not reported | Everything else: time to first token, end-to-end latency, queue time, KV and prefix cache, percentiles |
| API key | If started with `--api-key`, its metrics endpoint needs the key too |

- **Without `--metrics`** every metric panel says that metrics are off and names the
  flag.
- **Not engines of their own:** the model processes behind Ollama, and the children of a
  llama.cpp router. A router, which is started with no model, shows as running with
  nothing reported.
- **Sleeping.** The dashboard's polling does not keep a server from sleeping under
  `--sleep-idle-seconds`. It reads `/slots` only while requests are running.

## infernix

| | |
| --- | --- |
| Found as | A process running `infernix-serve`, or a container whose command runs it. The image name does not matter |
| Confirmed by | Its own `/health` and `/metrics` |
| Port | `--port` and `--host`, else 8080 |
| Reports | Throughput, running, queued and preempted requests, request total, time to first token and end-to-end latency (mean and percentiles), queue time, KV and prefix cache, speculative decoding (MTP and draft counters), time per output token (mean only), per-request decode speed |
| Not reported | Batch size, inter-token latency, percentiles of time per output token. infernix has no series that measures them |
| API key | If started with one, it answers only `/health` without it |

- **A launch with `--config <file>`** can set its host, port and model in that file,
  where detection does not look. A host process is then probed on port 8080 only, and a
  container on the ports it publishes. Point at such a server with
  `--engine infernix --engine-url http://<host>:<port>`.
- **Time per output token and per-request decode speed** come from its decode counters:
  decode tokens over the request-seconds of decode. Each decode round's wall time counts
  once for every request in the round. It leaves out the time a prefill holds decode up,
  so the figure can read a little faster than vLLM's for the same load. Both are
  weighted by tokens (total request-seconds over total decode tokens), where vLLM
  averages the time per output token of each request.
- **KV cache utilization** is the share of KV pages that eviction cannot free right now.
  Pages the prefix cache keeps but can evict count as free, as on vLLM.
- **What its used-pages gauge counts depends on the model's architecture.** The
  dashboard reads the architecture once per server start from the JSON view of
  `/metrics`:
  - `Qwen4ExpForCausalLM`, `Qwen3_5ForCausalLM` and `Qwen3_5MoeForCausalLM` count the
    evictable pages, which the dashboard takes off.
  - `Inkling2LoopForCausalLM` leaves them out already.
  - For any other architecture, and until the dashboard has read it, KV cache
    utilization stays blank.
- **The model name** comes from `/v1/models`.

## Hibana

| | |
| --- | --- |
| Found as | A process running `hibana serve`, or `sharar serve`, its former name. It may run on its own or behind its venv's Python, `python -m hibana`, `uv run` or `sudo`. Or a container whose command runs it |
| Confirmed by | `/health`, and `/v1/models` listing a model owned by `hibana` |
| Port | `--port`, else `HIBANA_PORT` if the dashboard can read the server's environment, else its target's port |
| Host | `--host`, else `HIBANA_HOST`. Probed on localhost when it binds every interface |
| Reports | Throughput, running and queued requests, request total, p50 and p95 of time to first token |
| Not reported | TTFT mean and p99, SLO goodput, end-to-end latency, inter-token latency, time per output token, queue time, batch size, KV and prefix cache, preemptions, speculative decoding |

The target is the one named on the command line, else by `HIBANA_TARGET`, else `27b`.
Each has a port of its own:

| Target | `27b` | `flashnext` | `nemotron` | `bolt` | `inkling` | `qwen4` |
| --- | --- | --- | --- | --- | --- | --- |
| Port | 30001 | 30004 | 30005 | 30006 | 30007 | 30008 |

- **Former names.** The dashboard reads each `HIBANA_` setting by its former `SHARAR_`
  name too.
- **A container only named like Hibana** must show `hibana serve` among its processes.
  The image name does not matter.
- **A port set only in Hibana's config file** is not read. Point at such a server with
  `--engine hibana --engine-url http://<host>:<port>`.
- **Time to first token.** Hibana computes the p50 and p95 over its most recent
  requests, up to 2048. It keeps no mean and no histogram, so the TTFT tile reads "not
  reported" at the mean and at p99.
- **Tensor-parallel serving** (`--tp 2`) is untested. The `hibana engine` ranks it
  starts are not matched on their own.
- **The model name** comes from `/v1/models`.

## Basalt

| | |
| --- | --- |
| Found as | The Python server that `basalt serve` starts (`python -m serve.server --engine-bin …/basalt`, behind `sudo` too), or a container whose command runs `basalt serve` |
| Confirmed by | `/health`, which names it and needs no key |
| Port | `--port`, else 8080, which is the official image's `EXPOSE` too |
| Host | `--host`. Probed on localhost when it binds every interface |
| Reports | Throughput, running and queued requests against its request slots, request total, prefix cache hits, speculative decoding (from its per-position draft counters), and time to first token, end-to-end latency and time per output token (means, percentiles and SLO goodput). For a mixture-of-experts model also expert placement and expert activity |
| Not reported | Queue time on its own, batch size, inter-token latency, KV cache use, preemptions |
| API key | If started with `--api-key-file`, it answers only `/health` without it |

- **A container only named like Basalt** must show that server among its processes. The
  image name does not matter.
- **The engine binary** that the server runs as a child (`basalt --serve`) opens no port
  and never shows up as an engine of its own.
- **A port set only in its config file** (`--config`) is not read. Point at such a
  server with `--engine basalt --engine-url http://<host>:<port>`.
- **Without its key** the status and the model still show. The metric panels say that
  authentication is required.
- **Time to first token** runs from a request's arrival, so it includes the time the
  request queued.
- **Live decode rate.** Basalt adds a request's tokens to its counters only when the
  request finishes. While requests run, the rate adds what they have generated so far,
  from `/slots`.
- **Live prefill rate** is Basalt's own read rate. It shows at the poll after a read
  reports it, and is never the rate of the read before.
- **Average decode rate** is the tokens of finished requests over the time they decoded,
  so it moves as each one finishes.
- **Raw completions** (`/v1/completions` and its KoboldCpp routes) are not timed by
  Basalt. They count in the tokens, the average and the request total, but not in the
  latencies or SLO goodput. Those panels then say how many requests they cover.
- **The Experts panel** shows how many of a mixture-of-experts model's routed experts
  the GPU expert cache holds, the GPU memory that cache takes, and the host RAM their
  copy takes. On a GB10 both come out of the one unified memory pool. The panel shows
  them side by side and never adds them up.
- **The Expert activity panel** is a map of the same experts, which you add to a page
  from the palette. A cell lights up while the model looks its experts up, and cools
  down after.
  - Basalt v0.7.3 and later send up to 576 cells that hold them all, 17 or 18 of 10,240
    to a cell.
  - v0.7.2 sends one expert to a cell, 640 of them as a sample. While all experts are in
    the GPU cache it counts no lookups, and the map stays dark. Update Basalt to see
    them.
- **For a dense model** both expert panels say "not reported".
- **Never read:** Basalt's state stream, request monitor, `/status` and logs.

[Discovery notes on Basalt](./basalt.md) cover its routes and metrics.

## TensorRT-LLM

| | |
| --- | --- |
| Found as | A process running `trtllm-serve` (by any path, as its console script under Python, or as `python -m tensorrt_llm.commands.serve`, behind `sudo` too), or a container whose command runs it, also behind NVIDIA's entrypoint |
| Confirmed by | `/v1/models`, which lists the model as owned by `tensorrt_llm` |
| Port | `--port`, else 8000 |
| Host | `--host`, default `localhost` |
| Needs | `return_perf_metrics: true` in its `--config` YAML. Some figures also need `enable_iter_perf_stats: true` |
| Reports | Throughput, request total, queue time, prefix cache hits (the prompt tokens served from the KV cache), speculative decoding (from its per-request draft counters), and time to first token, end-to-end latency and time per output token (means, percentiles and SLO goodput). From 1.4.0rc5 also running and queued requests, KV cache use and request slots |
| Not reported | Batch size, inter-token latency, preemptions |

It serves metrics only when its `--config` YAML turns them on. The requests in flight,
the KV cache and the request slots need the second key:

```yaml
return_perf_metrics: true      # mounts /prometheus/metrics
enable_iter_perf_stats: true   # requests running and waiting, KV cache, slots
```

Without the first, every metric panel says that the engine is running with metrics off,
and names `return_perf_metrics: true`.

**Detection**

- Start a container with `--host 0.0.0.0`. The default, `localhost`, is not reachable
  through a published port.
- NVIDIA's image (`nvcr.io/nvidia/tensorrt-llm/release`), or a container named after
  TensorRT-LLM, counts only once a `trtllm-serve` process runs in it. The image runs
  benchmarks and shells as much as servers.
- Its other subcommands (`disaggregated`, `mm_embedding_serve`, `embeddings`) and a
  `--grpc` server are not detected.
- The processes it runs are its PIDs, never engines of their own: `prte`, the MPI worker
  that holds the GPU memory, and the children that 1.4 starts with its own arguments.
- Point at a server the scan misses with
  `--engine tensorrt-llm --engine-url http://<host>:<port>`.

**Throughput**

TensorRT-LLM adds a request's tokens to its counters only when the request finishes, and
has no counter of the tokens in flight. Its throughput therefore moves only when
requests finish.

- It reads 0 tok/s until the first request finishes.
- Between finishes the live throughput holds the last reading. From 1.4.0rc5 it holds
  until the server shows no request running or waiting. On earlier releases it holds for
  as long as the last finished requests ran, then reads 0.
- The tokens that finish are read over the time their requests ran, which is their
  end-to-end latency less the time they waited for a slot:
  - One 1,500-token answer of 38 s reads 39 tok/s as it ends.
  - Eight requests that finish together read their sum.
  - A client that sends one request after another reads its own speed.
  - Requests that finish a second apart read the rate the engine served at while they
    ran, not the tokens over that second.
- While some requests of a batch still run, the rate counts only those that finished and
  reads low.
- The average is the tokens over the time requests were being served, with time they
  shared counted once.
- Prompt throughput is read the same way.

**Running and queued requests, KV cache use and request slots** show only from
TensorRT-LLM 1.4.0rc5 on, which the dashboard reads off its `/version`. Earlier releases
refresh those gauges only as a request finishes. They read "1 running" on an idle server
and never show a queue, so the dashboard says "not reported" rather than show them.

The dashboard reads `/prometheus/metrics` only. It never reads the JSON `/metrics`,
because every read of it takes stats away from other readers.

[Discovery notes on TensorRT-LLM](./tensorrt-llm.md) cover its routes and metrics.

## TensorFold

| | |
| --- | --- |
| Found as | A process running `tensorfold-native serve`, `tensorfold serve` or a family build's `tensorfold-<family> serve` (by any path, or the Python server's `python -m tensorfold serve`, behind `sudo` too), or a container whose command runs it |
| Confirmed by | The `Server: TensorFold` header that every answer carries |
| Port | `--port`, else 8080 |
| Host | `--host`, default `127.0.0.1` |
| Reports | Throughput, running and queued requests against its request slots (its `--parallel` lanes), request total, KV cache use, speculative decoding (its MTP counters), and time to first token, end-to-end latency and time per output token (means, percentiles and SLO goodput) |
| Reports at times | Prefix cache hits once it keeps prompt states, preemptions once it counts one, queue time only when started with `TENSORFOLD_PHASE_METRICS=1` |
| Not reported | Batch size, inter-token latency |
| API key | If started with `--api-key-file` or `TENSORFOLD_API_KEY`, which `tensorfold start` requires, it answers only `/health` without it |

**Detection**

- Start a container with `--host 0.0.0.0`. The default, `127.0.0.1`, is not reachable
  through a published port.
- The official image (`ghcr.io/ashhart/tensorfold`), or a container named after
  TensorFold, counts only once a `tensorfold-native serve` process runs in it. The
  image's entrypoint runs every subcommand.
- These servers are not detected:
  - the ones that `tensorfold start`, `chat`, `benchmark` and the router spawn on
    `--port 0`, on the host or in a container
  - a server on `--unix-socket` or `--listen-fd`
  - a server whose port is set only in a `--config` file, which is probed on 8080 only
- Point at one with `--engine tensorfold --engine-url http://<host>:<port>`.

**Metrics**

- Its metrics are always on. Without its key the status still shows, and the metric
  panels say that authentication is required. Give the dashboard the key, or launch the
  server with `--metrics-open`.
- TensorFold adds a request's tokens to its token counters only when the request
  finishes. Its throughput is therefore read off its scheduler's counters, which count
  each token as it is decoded or prefilled. The live rate is the tokens since the last
  poll over the seconds since. The average is the tokens over the seconds requests were
  decoding.
- An engine that publishes no scheduler counters, such as Flash Next's family round
  planner, has its throughput read as TensorRT-LLM's is. That is the tokens of the
  requests that finished over the seconds they decoded and prefilled, held between
  finishes while requests run.
- Started with `--idle-unload`, it parks its model when idle, and the dashboard's
  polling does not keep it loaded. A parked engine shows as running and idle, never as
  restarted. Its rates, requests and KV cache read 0, and its totals carry on. It
  reloads on the next request.

Verified against v1.4.2. [Discovery notes on TensorFold](./tensorfold.md) cover its
routes and metrics.

## DGPP

| | |
| --- | --- |
| Found as | A process running `dgpp-serve` (behind `sudo` too) at rank 0 (`--rank` absent or `--rank 0`), or a container whose command runs it |
| Confirmed by | `/health` (`"status": "ok"`) and `/v1/models` (`owned_by: "dgpp"`) |
| Port | `--port`, else 8080 |
| Host | `--bind-host`, when that is an IPv4 address |
| Reports | Throughput, running and queued requests against `request_slots` (`dgpp_max_concurrent_requests`), request total, queue time, KV cache use, and all four latencies (TTFT, E2E, ITL and TPOT) with means, percentiles and SLO goodput |
| Reports at times | Prefix cache when `dgpp_prefix_cache_slots > 0`, speculative decoding when `dgpp_spec_decode_depth > 0` |
| Not reported | Batch size, preemptions, expert placement, expert activity |

**Detection**

- Peer ranks (`--rank > 0`) and `--memory-plan` dry runs serve no OpenAI HTTP API and
  are ignored, in a container too.
- A container named or tagged after DGPP counts only once a `dgpp-serve` process runs in
  it.
- The dashboard never opens a `--config` file. Launched with one and no `--port`, DGPP
  is looked for on 8000, 18080 and 8080.
- A server on any other port set only in that file is not found unless its container
  publishes that port. A server on `--port 0` is not found either.
- Point at such a server with `--engine dgpp --engine-url http://<host>:<port>`. Both
  flags are needed, and the URL is polled as DGPP without being probed first.

**Metrics**

- Each poll reads `/metrics/prometheus`, not `/metrics`, which returns JSON.
- DGPP measures ITL per engine pass, not per token. With speculative decoding a pass
  delivers several tokens, so ITL reads higher than TPOT.
- TTFT percentiles can read higher than any real request, because DGPP's histogram
  buckets are coarse.

Verified against responses captured from build `0.4.0+gb3a0f9979b90.dirty`, and on
2026-12-18 against a live DGPP 0.4.2 (`0.4.2+g5f96b86931a3`) on a DGX Spark, where the
values matched `/metrics/prometheus`. [Discovery notes on DGPP](./dgpp.md) cover its
routes and metrics.

## NemoChonk

| | |
| --- | --- |
| Found as | A Python process running NemoChonk's `server/http_server.py` or `server.http_server` module, or a container whose image, name or command identifies it |
| Confirmed by | Its own `/metrics` readiness gauge |
| Port | `--port`, else 8888 from `scripts/config.sh` |
| Reports | Throughput, running and queued requests, request total, KV and prefix cache, token totals and caching, and MTP speculative decoding |
| Not reported | vLLM latency histograms, request slots, batch size, queue time and other scheduler timing groups |
| API key | Supported through `--engine-api-key` for a manual endpoint |

- Detection reads `--host`, `--port`, `--model-dir`, `--model-name` and
  `--served-model-name`. Model identity comes from `/v1/models` when available.
- A launch wrapper can override the default port. For an instance on port `8008`, pass
  `--engine nemochonk --engine-url http://localhost:8008`, or set
  `SPARK_DASHBOARD_ENGINE=nemochonk` and `SPARK_DASHBOARD_ENGINE_URL=http://localhost:8008`.
- Its scheduler timing counters do not map to the dashboard's latency metric groups, so
  those panels read "not reported" rather than substituting another value.


## Ollama

| | |
| --- | --- |
| Found as | A process running `ollama serve`, or a container from the `ollama/ollama` image |
| Confirmed by | Its own API, `/api/version` and `/api/ps` |
| Port | Where `OLLAMA_HOST` binds it, if the dashboard can read the server's environment, else 11434 |
| Reports | Its status, its GPU, and the models it has loaded now (name, parameter size, quantization, size) |
| Not reported | Every metric |

- **No metric panels.** Ollama exposes no server-side metrics, and no flag adds any.
  Every metric panel bound to it says "not reported".
- **One engine, many models.** An Ollama server is one engine however many models come
  and go. One with nothing loaded is running and idle.
- **On another port.** A native Ollama usually runs as its own user, so its environment
  is unreadable. If it listens anywhere but the default, pass
  `--engine ollama --engine-url http://<host>:<port>`.
