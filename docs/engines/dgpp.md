# DGPP engine: discovery notes

Discovery for adding [DGPP](https://github.com/HawkBearPig/dgpp)'s server, `dgpp-serve`, as a spark-dashboard engine. Verified against a live `dgpp-serve` (v0.4.0) running on a DGX Spark (GB10). The adapter is `src/engines/dgpp.rs`.

The metric names come from `src/engines/fixtures/dgpp_metrics.txt`, whose `dgpp_build_info` reads `version="0.4.0+gb3a0f9979b90.dirty"`: a build from a modified tree at commit `b3a0f9979b90`, serving `Qwen4-35B-A3B`. The adapter's author also ran it against v0.4.2, built from source on 2026-12-14 and serving Qwen4 (reported in #204); no fixture was captured from that version.

## Launch and configuration

```bash
dgpp-serve --config /path/to/cluster.resolved.json --rank 0
# or directly:
dgpp-serve --model org/model --port 8000 --bind-host 0.0.0.0
```

- **Default port**: `8080` (`apps/dgpp_serve.cpp` initializes `uint16_t port = 8080`), overridden by `--config` (`http.port` then `ports.http`), then by CLI `--port`. When `--config` is unreadable (for example under systemd `ProtectHome=true` when the config lives under `/home`), detection falls back across ports `8000`, `18080`, and `8080`; for custom ports behind `ProtectHome=true`, pass `--engine dgpp --engine-url http://localhost:<port>`.
- **Multi-rank clusters**: Only rank 0 (`--rank` omitted or `--rank 0`) serves the HTTP OpenAI API and `/metrics/prometheus`. Peer ranks (`--rank > 0`) only run an optional `dgpp_rank_*` listener and are skipped by detection.
- **Model identity**: `model` in `--config` (or `--model`) carries the Hugging Face repo (`ORG/NAME`) for metadata enrichment and provider avatar lookup even when `engine.model_alias` (or `--model-alias`) sets a shorter `/v1/models` id.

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
| `ttft_*` | `dgpp_time_to_first_token_seconds` | `prefix_cache="hit"` and `"miss"` merged |
| `queue_time_ms` | `dgpp_request_queue_time_seconds` | Histogram mean |
| `e2e_*` | `dgpp_e2e_request_latency_seconds` | Histogram mean, percentiles, SLO goodput, buckets |
| `itl_*` | `dgpp_inter_token_latency_seconds` | Pass-to-pass token delivery gap histogram |
| `tpot_*`, `per_request_tps` | `dgpp_request_time_per_output_token_seconds` | Per-request TPOT histogram & `1000 / tpot_ms` |

Not reported (`not reported` in UI): `BatchSize` (no cross-phase per-iteration token histogram), `Preemptions` (no preemption/swap counter), and `ExpertPlacement` (weights stay resident). `PrefixCache` is omitted when `dgpp_prefix_cache_slots == 0` (`--no-prefix-cache`).
