# DGPP engine: discovery notes

Discovery for adding [DGPP](https://github.com/HawkBearPig/dgpp)'s server, `dgpp-serve`, as a spark-dashboard engine. Verified 2026-12-18 on a DGX Spark (GB10) against a live `dgpp-serve` 0.4.2 (build `0.4.2+g5f96b86931a3`, the prebuilt aarch64 package) serving `Qwen/Qwen4-35B-A3B-FP8`: the dashboard values matched `/metrics/prometheus`. The adapter is `src/engines/dgpp.rs`.

The metric names come from `src/engines/fixtures/dgpp_metrics.txt`, whose `dgpp_build_info` reads `version="0.4.0+gb3a0f9979b90.dirty"`: a build from a modified tree at commit `b3a0f9979b90`, serving `Qwen4-35B-A3B`; no fixture was captured from 0.4.2.

## Launch and configuration

```bash
dgpp-serve --config /path/to/cluster.resolved.json --rank 0
# or directly:
dgpp-serve --model org/model --port 8000 --bind-host 0.0.0.0
```

- **Port**: `--port`, else `8080` (`apps/dgpp_serve.cpp` initializes `uint16_t port = 8080`). Detection never opens the `--config` file, whose path is another process's to choose. A launch with `--config` and no `--port` is probed on `8000` (DGPP's shipped templates), `18080` (its `.env.example`) and `8080`, in that order; one with neither on `8080` alone. A custom port set only in the config file (`http.port`, `ports.http`) is not found, unless it is a container's published port, nor is `--port 0`.
- **Servers detection misses**: `--engine dgpp --engine-url http://<host>:<port>`. Both flags are needed, paired by position. The URL is used as given: it is polled as DGPP without a probe, and stays listed while the server is down.
- **Bind host**: `--bind-host` takes an IPv4 address (default `0.0.0.0`). It is probed there, or on `localhost` for `0.0.0.0` and for anything that is not an IPv4 address.
- **Multi-rank clusters**: Only rank 0 (`--rank` omitted or `--rank 0`) serves the HTTP OpenAI API and `/metrics/prometheus`. Peer ranks (`--rank > 0`) only run an optional `dgpp_rank_*` listener and are skipped by detection, natively and in a container, as is a `--memory-plan` run.
- **Model identity**: the name follows the shared rule in `src/engines/model_info.rs`: the `/v1/models` id when it carries an `ORG/` prefix, else the `--model` value from the command line, else the id as-is. So with `--model Qwen/Qwen4-35B-A3B-FP8` on the command line and the alias `Qwen4-35B-A3B` set only in the config file, the dashboard shows the `--model` value while `/v1/models` lists the alias. The official name and the provider's logo are looked up from `--model` or `--checkpoint-dir`, else from the `/v1/models` id ([ADR-0008](../adr/0008-a-model-is-identified-by-name.md)).

## Endpoints

| Route | Response | Read by dashboard |
|---|---|---|
| `GET /health` | `200 {"status":"ok","model":"..."}` (or `503 {"status":"failed",...}`) | health check & probe |
| `GET /v1/models` | `200 {"object":"list","data":[{"id":"...","owned_by":"dgpp",...}]}` | probe & model identity |
| `GET /metrics`, `GET /v1/metrics` | JSON scheduler/service/prefix_cache/nvme_cache snapshot | not read |
| `GET /metrics/prometheus` | Prometheus text 0.0.4 (`dgpp_*` families) | every poll |

## Metrics mapping (`GET /metrics/prometheus`)

| Dashboard field | DGPP Prometheus source | Notes |
|---|---|---|
| `active_requests`, `queued_requests` | `dgpp_num_requests_running`, `dgpp_num_requests_waiting` | Live gauges |
| `request_slots` | `dgpp_max_concurrent_requests` | Live gauge (`RequestSlots`) |
| `kv_cache_percent` | `dgpp_kv_cache_usage_perc * 100` | Live ratio (`0..1` -> `%`) |
| `tokens_per_sec`, `total_generation_tokens` | `dgpp_generation_tokens_total` | Live-incremented per token |
| `prompt_tokens_per_sec`, `total_prompt_tokens` | `dgpp_prompt_tokens_total` | Live-incremented (cached + computed) |
| `per_request_prompt_tps` | `dgpp_prompt_tokens_computed_total / dgpp_prefill_request_seconds_total` | Computed tokens over prefill compute seconds |
| `total_requests` | `dgpp_time_to_first_token_seconds_count` | Also warmup trigger key |
| `prefix_cache_hit_rate` | `dgpp_prompt_tokens_cached_total / dgpp_prompt_tokens_total * 100` | Enabled when `dgpp_prefix_cache_slots > 0` |
| `prefix_cache_queries_total` | `dgpp_prompt_tokens_total` | Token volume when prefix cache is enabled |
| `spec_decode_*` | `dgpp_spec_decode_num_{drafts,draft_tokens,accepted_tokens}_total` | Populated when `dgpp_spec_decode_depth > 0` |
| `ttft_*` | `dgpp_time_to_first_token_seconds` | `prefix_cache="hit"` and `"miss"` merged. DGPP's histogram buckets are coarse, so percentiles can read higher than any real request |
| `queue_time_ms` | `dgpp_request_queue_time_seconds` | Histogram mean |
| `e2e_*` | `dgpp_e2e_request_latency_seconds` | Histogram mean, percentiles, SLO goodput, buckets |
| `itl_*` | `dgpp_inter_token_latency_seconds` | Gap between engine passes, not between tokens: with speculative decoding a pass delivers several, so ITL reads higher than TPOT (33 ms against 12.5 ms in the fixture) |
| `tpot_*`, `per_request_tps` | `dgpp_request_time_per_output_token_seconds` | Per-request TPOT histogram & `1000 / tpot_ms` |

Not reported (`not reported` in UI): `BatchSize` (no cross-phase per-iteration token histogram), `Preemptions` (no preemption/swap counter), and `ExpertPlacement` (weights stay resident). `PrefixCache` is omitted when `dgpp_prefix_cache_slots == 0` (`--no-prefix-cache`).
