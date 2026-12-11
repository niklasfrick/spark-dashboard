# TensorFold engine: discovery notes

Discovery for adding [TensorFold](https://github.com/ashhart/TensorFold)'s server, `tensorfold-native serve`, as a spark-dashboard engine (#155). Verified 2026-12-11 on a DGX Spark against v1.4.2, the newest stable release then, from its Linux release archive (`tensorfold-1.4.2-linux-aarch64`) and from the official image `ghcr.io/ashhart/tensorfold:v1.4.2`, serving `mlx-community/Qwen3.5-2B-MLX-4bit`. The adapter is `src/engines/tensorfold.rs`; [what it reads](#what-spark-dashboard-reads) is at the end.

## Launch

```bash
# release archive
tensorfold-native serve /srv/models/qwen35-2b --host 127.0.0.1 --port 8080 \
  --name qwen3.5-2b --parallel 4 --context 8192 --prompt-cache-gib 1

# official image: the entrypoint is tensorfold-native, the command its arguments
docker run -d --name tensorfold --gpus all -p 127.0.0.1:8080:8080 \
  -v ./hf:/huggingface ghcr.io/ashhart/tensorfold:v1.4.2 \
  serve /models/qwen35-2b --host 0.0.0.0 --name qwen3.5-2b --parallel 2 --prompt-cache-gib 1
```

`serve` listens on `127.0.0.1:8080` by default; a container needs `--host 0.0.0.0` to be reachable through a published port. The image has `EXPOSE 8080` and `HF_HOME=/huggingface`. The captures pass `--prompt-cache-gib 1`: upstream's default on unified-memory CUDA is half the free memory, 16 GiB at least. The flags that decide what the dashboard can read:

| Flag | Effect |
| --- | --- |
| `--api-key-file`, `--api-key`, or `TENSORFOLD_API_KEY` (environment) | every route but `/`, `/health` and `/slide` needs a bearer key; `/health` says only `{"status": "ok"}`. `tensorfold start`, the README's quick start, requires `TENSORFOLD_API_KEY`, so that path is always keyed |
| `--metrics-open` | frees `/metrics`, `/v1/metrics` and `/v1/load` of a keyed launch |
| `TENSORFOLD_PHASE_METRICS=1` (environment) | publishes the queue histograms, `request_queue_seconds` and its mirror |
| `--prompt-cache-gib GIB` | the memory for kept prompt states; the prompt cache families appear only from an engine that keeps them |
| `--parallel N` | the lanes: requests the engine runs side by side, `tensorfold:lanes` |
| `--idle-unload SECONDS` | parks the model when idle, see [trap 3](#traps) |

There is no flag that turns metrics off: the metrics routes are mounted on every launch.

## Routes

Every answer, error and 503 included, carries `Server: TensorFold`.

| Route | Answer | Read by the dashboard |
| --- | --- | --- |
| `GET /health` | open: 200 with `status`, `model`, `model_ids`, `max_batch_size`, `memory`, a `live` block, `version` (`1.4.2`), `backend` (`cuda`) and `device`; keyed: 200 `{"status": "ok"}`; parked, reloading or switching models: 503 `{"status": "unavailable"}` | health check, probe |
| `GET /v1/models` | `{"object": "list", "data": [{"id": "qwen3.5-2b", "owned_by": "tensorfold", "capabilities": {…}}]}`, parked too; keyed without a key: 401 | model |
| `GET /v1/metrics`, `GET /metrics` | the same Prometheus text, names prefixed `tensorfold:`, vLLM-named mirrors beside them; keyed without a key: 401 `invalid_api_key` with `WWW-Authenticate: Bearer`; a key without the scope: 403 `insufficient_scope` | `/v1/metrics`, every poll |
| `GET /v1/load`, `/`, `/slide`, the dashboard and control routes | | never |

## Metrics

Each name below is `tensorfold:<name>` on the wire; the parser reads it as `tensorfold_<name>`.

| Family | Type | Dashboard field | Note |
| --- | --- | --- | --- |
| `scheduler_tokens_total{mode}` | counter | `tokens_per_sec` (`decode`), `prompt_tokens_per_sec` (`prefill_compute` + `prefill_cache`), and the averages | counted as the scheduler works each token, trap 1; only on the shared lane host, trap 2 |
| `generation_tokens_total`, `prompt_tokens_total` | counters | `total_generation_tokens`, `total_prompt_tokens`, `prefix_cache_queries_total` | of finished requests |
| `time_to_first_token_seconds` | histogram | `ttft_ms`, TTFT percentiles and tail, buckets, goodput; its count is `total_requests` and the warmup counter | `requests_total{key,status}` is per key and HTTP status, and not read |
| `request_latency_seconds` | histogram | `e2e_latency_ms`, E2E percentiles, buckets, goodput | |
| `request_time_per_output_token_seconds` | histogram | `tpot_ms`, `per_request_tps` = 1000 / TPOT, TPOT percentiles, buckets, goodput | |
| `request_prefill_seconds_sum` | histogram sum | `per_request_prompt_tps` = (prompt − cached) / prefill seconds | the tokens prefilled over the time spent prefilling them |
| `request_decode_seconds` | histogram | with the prefill seconds, the finished requests' time in service: the token rates without the scheduler's counters, trap 2 | |
| `request_queue_seconds` | histogram | `queue_time_ms` | only with `TENSORFOLD_PHASE_METRICS=1` |
| `requests_running`, `requests_waiting` | gauges | `active_requests`, `queued_requests` | dropped while parked |
| `lanes` | gauge | `request_slots` | the `--parallel`; published parked too |
| `kv_cache_usage_ratio` (`kv_cache_usage_perc` as fallback) | gauge, 0–1 | `kv_cache_percent` | one series per pool, averaged |
| `prompt_tokens_cached_total` | counter | `prefix_cache_hit_rate` = cached / prompt × 100 | only from an engine that keeps prompt states |
| `mtp_drafted_total`, `mtp_accepted_total` (`spec_decode_num_*_tokens_total` as fallback) | counters | draft and accepted tokens, acceptance rate, live acceptance rate | of finished requests |
| `preemptions_total` | counter | `preemptions_total` | where the engine counts preemptions |
| `engine_parked` | gauge | none: 1 reads as an idle engine | trap 3 |
| `prompt_cache_miss_total{reason}` | untyped | none | counted per load, trap 3 |

Groups. Always declared: active requests, the request total, KV cache, speculative decoding, TTFT mean, percentiles and tail, E2E and TPOT mean and percentiles, and request slots. Declared once a scrape has shown their family, and kept through scrapes that drop it, a parked engine's among them (a counter a scrape leaves out reads as it last stood): throughput (the scheduler's counters or the finished requests'), queue time, prefix cache and preemptions. Never: batch size (tokens per decode round is draft acceptance, not a batch size), inter-token latency (no histogram but TPOT's) and expert placement. As captured: open, 15 groups (all but queue time); keyed with phase metrics, 16; first seen parked, 13, the 12 always declared and throughput, until the model is back; #155's family build, the same 13.

Mean acceptance length is not shown: `decode_rounds_total` is no count of draft attempts (57,275 drafted over 20,244 rounds on the capture, 2.83 a round), and there is no other.

## Traps

1. **Tokens and requests are counted when a request finishes**, as TensorRT-LLM's are. A counter delta over the poll reads a whole answer as made in one second. `scheduler_tokens_total{mode}` counts each token as it is decoded, prefilled or read from a kept prompt state, so the live rates are its deltas over the seconds between polls (`WorkRates`). The average weighs each poll by the seconds requests were decoding: a poll with requests running at both ends counts all its seconds; one that saw requests start or end counts only as long as its tokens took at the pace of the last poll whose requests ran throughout at one count. The open `/health` `live` block (tokens in the last 2 s) is not used: a keyed launch does not have it, and the scheduler reads the same either way.

   Replayed through the adapter from the 1 s scrapes of four load runs (`tensorfold_series.tsv`) against the clients' own clock (`tensorfold_streams.tsv`): the live rates add up to each run's tokens within 0.2 % (−0.17 % short, −0.03 % long, keyed and container). Each phase's average against its tokens over the seconds its answers ran: short answers 1, 2, 4 side by side +0.3, +0.6, +1.8 %; long ones 1, 2, 4, 6 on four lanes +0.4, −5.2, −0.5, −2.6 %; keyed 1, 2, 4 −3.8, −0.9, +0.2 %; in the official container +0.3 %. The −5.2 % phase ends in drafts accepted whole, 1,477 tokens in 0.57 s. The running average over each whole run is within 4 %.
2. **The scheduler family is the shared-lane host's.** An engine TensorFold serves on its shared-lane host publishes it, the captured one included. An engine served another way (the family round planners, Flash Next's one-reply-at-a-time host among them) does not (`zig/src/core/lane_host_load.zig`, `docs/api.md` "A family round planner publishes no work group"). Its token rates are then read off the finished requests, as TensorRT-LLM's are (`FinishedRates`, shared with that adapter): the tokens a poll sees finish over the seconds those requests decoded and prefilled (`request_decode_seconds` and `request_prefill_seconds`, the queue left out), held between finishes while requests run or wait, 0 once none do. The same four load runs replayed without the scheduler's counters: the running average reads each run's tokens over the seconds its answers ran within 2 % (−2.0 % after the keyed run's four on two lanes, the rest within 1 %). From #155's scrape of a family build without them (deepseek-v4.1-flash, v1.2.5), a client sending one reply after another reads its own speed within 0.5 %, at each finish, between finishes and on average. No such engine was run here.
3. **Idle unload.** Measured with `--idle-unload 30`: the dashboard's polling of `/health`, `/v1/metrics` and `/v1/models` once a second does not keep the model loaded. Parked, `/health` is a 503 `{"status": "unavailable"}`, `/v1/models` still answers, `engine_parked` is 1 and the scrape drops the engine's own families: the scheduler, requests running and waiting, the KV cache, the prompt cache, preemptions and their mirrors. A scrape a second after unloading has `engine_parked` 0 with those families already gone. The finish-time counters carry on across the reload (200 generated tokens parked, 400 after one more request). So a 503 `unavailable` reads as running (it loads the model on the next request), and a scrape without `requests_running` or with `engine_parked` 1 as idle: rates, requests in flight and KV cache 0, the dropped families at their last values, never a restart. Draining and a failed engine are errors.

   One dropped family comes back from zero instead: the prompt cache's misses, `prompt_cache_miss_total{reason}`, untyped and without a `# HELP`, are counted per load. Scraped every 0.1 s through two idle unload cycles, they read 4 and then 7 before the engine parked, and 1 at the first miss after each reload; every other family came back where it stood. No figure reads them, and the adapter drops them from each scrape: held through the parked scrapes, they would fall at the reload and read as a restart, so the session would warm up again and the request that reloaded the model would go uncounted.
4. **A refused scrape is a missing key, never metrics off.** 401 and 403 latch "authentication required" until a scrape is read again; the first refusal is logged once.
5. **The prompt rate includes cached tokens, the per-request prompt rate does not.** `prompt_tokens_total` counts the tokens read from a kept prompt state; `per_request_prompt_tps` takes them off, since the prefill seconds did not read them.

## Detection

- **Process**: `tensorfold-native` or `tensorfold` (Homebrew links both to one binary), or a family build `tensorfold-<family>` (`tensorfold-dsv41`), by any path, or the Python server's `python -m tensorfold` or its `tensorfold` script as the interpreter runs it, with `serve` as its subcommand, each behind `sudo` too. The subcommand comes first: the server refuses `tensorfold-native --config f serve`. Not `start`, `chat`, `benchmark`, `pull`, `models`, `info` or any other subcommand, and not `serve --router`. The model is the word after `serve` (`@revision` stripped); `--host`, `--port` and `--name` are read in both `--flag value` and `--flag=value` form, the last repeated one counting, the loopback's 8080 by default.
- **Not detected**: the servers `start`, `chat`, `benchmark` and the router spawn on `--port 0` (the kernel picks the port), on the host and in a container alike, and a server on `--unix-socket` or `--listen-fd`, which opens no TCP port. A port set only in a `--config` TOML file is not read: such a host process is probed on 8080 only. Point at any of them with `--engine tensorfold --engine-url http://<host>:<port>`.
- **Container**: a command running `tensorfold-native serve` (the image's entrypoint and command read together) is a strong signal. The official image `ghcr.io/ashhart/tensorfold`, whose entrypoint runs every subcommand, and a name containing `tensorfold` are weak: a `tensorfold-native serve` process must show in `docker top`. The port is that of the serve launch on the container's command, else of the first serve process that names one; a container whose only servers are the `--port 0` children of the router, `start`, `chat` or `benchmark` has none and is skipped.
- **Probe**: the `Server: TensorFold` header on a 2xx or 503 `/health`, keyed and parked too. It tells TensorFold from llama-server on their shared port 8080; the llama.cpp, SGLang, Ollama, infernix, Hibana, Basalt and TensorRT-LLM probes reject it. vLLM's probe takes any 2xx `/health`, TensorFold's too, which is harmless: a candidate is probed as vLLM only when its command or image says vLLM. Where a proxy strips the header, an open 2xx `/health` that lists `model_ids`, or names its backend `tensorfold` as the Python server 0.6.6 does, stands in. The Python server is detected but was not run.

## Fixtures

In `src/engines/fixtures/`, `curl -i` answers verbatim but for the series, the idle unload cycle and #155's scrape, paths neutralized:

| File | What |
| --- | --- |
| `tensorfold_health.txt`, `tensorfold_v1_models.txt` | open `/health` and `/v1/models` |
| `tensorfold_metrics_fresh.txt` | open, loaded, before any request |
| `tensorfold_metrics_busy.txt` | four requests running, two waiting, on four lanes |
| `tensorfold_metrics_prompt_cache.txt` | after prompt cache hits, five preemptions |
| `tensorfold_keyed_health.txt`, `tensorfold_keyed_models_401.txt`, `tensorfold_keyed_metrics_401.txt` | `--api-key-file` launch without a key |
| `tensorfold_keyed_completions_403.txt` | a key without the scope for the route |
| `tensorfold_keyed_metrics.txt` | the keyed scrape with a key, `TENSORFOLD_PHASE_METRICS=1` |
| `tensorfold_parked_health.txt`, `tensorfold_parked_models.txt`, `tensorfold_parked_metrics.txt` | `--idle-unload 30`, parked |
| `tensorfold_unloading_metrics.txt` | a second after unloading |
| `tensorfold_reloaded_metrics.txt` | reloaded by the next request |
| `tensorfold_cycle_loaded_metrics.txt`, `…_parked_…`, `…_reloading_…`, `…_reloaded_…` | the bodies only: one idle unload cycle of a `--idle-unload 30` launch, scraped every 0.1 s: loaded and idle after four requests, parked, reloading for a 200-token request, and that request finished; the prompt cache's misses read 4, gone, gone, 1 |
| `tensorfold_container_health.txt`, `tensorfold_docker.json` | the official image, its inspect trimmed |
| `tensorfold_proc_serve.cmdline`, `…_default_port`, `…_keyed`, `…_container` | the servers' argv |
| `tensorfold_flash_metrics.txt` | the body only: #155's scrape of deepseek-v4.1-flash on a v1.2.5 family build, which publishes no scheduler counters |
| `tensorfold_series.tsv`, `tensorfold_streams.tsv` | not bodies: the scheduler's counters, the finished requests' (tokens, decode and prefill seconds, count) and the running and waiting gauges of the 1 s scrapes of four load runs, and each answer's start, end and tokens as its client saw them, the rate replay's input |

## What spark-dashboard reads

Per poll, `GET /v1/metrics`. Per engine session, `GET /v1/models`. For health, `GET /health`. Nothing else. TensorFold has no `--demo` simulator.
