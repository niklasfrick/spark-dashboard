# TensorRT-LLM engine: discovery notes

Discovery for adding [TensorRT-LLM](https://github.com/NVIDIA/TensorRT-LLM)'s OpenAI-compatible server, `trtllm-serve`, as a spark-dashboard engine (#145). Captured 2026-12-11 on a DGX Spark against NVIDIA's images `nvcr.io/nvidia/tensorrt-llm/release:1.3.0` (the newest final release then) and `:1.4.0rc6`, serving `nvidia/Qwen3-8B-NVFP4`, and on 1.3.0 `nvidia/Qwen3.6-35B-A3B-NVFP4` with MTP drafts. The adapter is `src/engines/trtllm.rs`; [what it reads](#what-spark-dashboard-reads) is at the end.

Source citations are paths in the TensorRT-LLM repo at `v1.3.0` unless they name 1.4.0rc6.

## Launch

```bash
docker run -d --name trtllm --gpus all --ipc=host \
  --ulimit memlock=-1 --ulimit stack=67108864 \
  -p 127.0.0.1:8010:8000 \
  -v ~/.cache/huggingface/hub:/root/.cache/huggingface/hub:ro \
  -v ./config:/config:ro \
  nvcr.io/nvidia/tensorrt-llm/release:1.3.0 \
  trtllm-serve nvidia/Qwen3-8B-NVFP4 --host 0.0.0.0 --port 8000 --config /config/metrics-on.yaml
```

`--host` defaults to `localhost`, which a published port cannot reach: a container needs `--host 0.0.0.0`. The `--config` YAML (also spelled `--extra_llm_api_options`) holds the LLM API's options; two of them decide what the dashboard can read:

```yaml
return_perf_metrics: true      # mounts /prometheus/metrics, the request families
enable_iter_perf_stats: true   # the iteration families: running, waiting, KV cache, slots
```

Without `return_perf_metrics`, `/prometheus/metrics` answers 404 `{"detail":"Not Found"}` and the panels say the engine runs with metrics off. Without `enable_iter_perf_stats`, the scrape has no `trtllm_num_requests_*`, `trtllm_kv_cache_*` gauge or `trtllm_max_num_active_requests`.

Mount only `hub/` read-only. With all of `~/.cache/huggingface` read-only the load fails writing `modules/hf_remote_code.lock`.

### Process layout

```
python3 /usr/local/bin/trtllm-serve MODEL --host 0.0.0.0 --port 8000 --config ...   (pid 1 in the container, ~240 MiB GPU)
└── prte --prtemca schizo prte --no-ready-msg ...
    └── python3 -R -c <script> -m mpi4py.futures.server                          (the model, ~8.9 GiB GPU)
```

1.4.0rc6 adds seven children of the server with its own arguments plus `--gpus_per_node 1`: they read as the same endpoint, so they join the server's engine. The GPU memory is two levels below the server, in a process whose arguments name nothing of TensorRT-LLM and that no matcher claims. The whole tree is the engine's PIDs.

## Routes

| Route | Answer | Read by the dashboard |
| --- | --- | --- |
| `GET /health` | 200 with an empty body; 503 `LLM is unavailable. Please check the server logs for more details.` | health check, probe |
| `GET /version` | `{"version":"1.3.0"}`, `{"version":"1.4.0rc6"}` | with the model, once per engine session |
| `GET /v1/models` | `{"object":"list","data":[{"id":"nvidia/Qwen3-8B-NVFP4","object":"model","created":…,"owned_by":"tensorrt_llm"}]}` | model, probe |
| `GET /prometheus/metrics` | Prometheus text, or 404 with metrics off. A `MultiProcessCollector` over mmap files: any number of readers | every poll |
| `GET /metrics` | JSON iteration stats | **never**: each read drains stats other readers wait for (with Prometheus on, the buffer the operator's own poller reads) |
| `GET /kv_cache_events` | a consuming queue | never |
| `GET /health_generate` | runs a generation | never |
| `GET /steady_clock_offset`, `/server_info`, `/energy_metrics` | sleeps; can block the server on an RPC; energy | never |

Stock `trtllm-serve` has no API key. A 401 or 403 comes only from an operator's `--middleware`, which wraps every route: the dashboard then says authentication is required, and takes the key as for the other engines (`--engine-api-key`, `--provider-api-key`).

## Metrics

Every series carries `model_name` and `engine_type` (`pytorch`). Gauges also carry `pid`, because the server runs `prometheus_client` in multiprocess mode with gauge mode `all`: one series per process, `pid="1"` in a container. 1.4.0rc6 adds `dp_rank` to the KV cache gauges.

| Family | Type | Dashboard field | Note |
| --- | --- | --- | --- |
| `trtllm_generation_tokens_total` | counter | `tokens_per_sec`, `avg_tokens_per_sec`, `total_generation_tokens` | moves when a request finishes; rates over the time the request ran, trap 1 |
| `trtllm_prompt_tokens_total` | counter | `prompt_tokens_per_sec`, `avg_prompt_tokens_per_sec`, `total_prompt_tokens`, `prefix_cache_queries_total` | same |
| `trtllm_request_success_total` | counter, `finished_reason` | `total_requests`; the warmup counter | one per finished output candidate: `n=2` adds 2 |
| `trtllm_prompt_cached_tokens_total` | counter | `prefix_cache_hit_rate` = cached / prompt × 100 | 0 % with `kv_cache_config.enable_block_reuse: false` |
| `trtllm_time_to_first_token_seconds` | histogram | `ttft_ms`, TTFT percentiles, buckets, goodput | from arrival, queue included. Buckets from 1 ms |
| `trtllm_request_prefill_time_seconds_sum` | histogram sum | `per_request_prompt_tps` = (prompt − cached) / prefill seconds | the tokens read over the time spent reading them, as Basalt's |
| `trtllm_e2e_request_latency_seconds` | histogram | `e2e_latency_ms`, E2E percentiles, buckets, goodput; less the queue time, the span the token rates are read over | lowest bucket 0.3 s: a p50 below it is interpolated inside one bucket |
| `trtllm_time_per_output_token_seconds` | histogram | `tpot_ms`, `per_request_tps`, TPOT percentiles, buckets, goodput | `(last − first) / (tokens − 1)` per request; single-token answers are not observed. Lowest bucket 10 ms: above 100 tok/s per request every observation lands in it |
| `trtllm_request_queue_time_seconds` | histogram | `queue_time_ms`; taken off the E2E latency for the token rates' span | arrival to first scheduling; zero is observed |
| `trtllm_spec_decode_drafted_tokens_total`, `…_accepted_tokens_total` | counters, `token_position` | draft and accepted tokens (summed over positions), drafts (`token_position="0"`), acceptance rate, mean acceptance length | per request, lossless |
| `trtllm_num_requests_running`, `…_waiting` | gauges | `active_requests`, `queued_requests` | from 1.4.0rc5 only, see below |
| `trtllm_kv_cache_utilization` | gauge, 0–1 | `kv_cache_percent` | from 1.4.0rc5 only |
| `trtllm_max_num_active_requests` | gauge | `request_slots` | `max_batch_size`; 0 until the first iteration on 1.3.0. From 1.4.0rc5 only, with the active requests it is shown under |

Never declared: batch size (no tokens-per-step series: `trtllm_avg_decoded_tokens_per_iter` is one iteration's tokens per request, `trtllm_prefill_batch_tokens` context tokens per prefill iteration), preemptions (`trtllm_num_paused_requests` is a gauge of requests paused now, not a counter), inter-token latency (no histogram; TPOT is a per-request mean) and expert placement (no series).

Read for nothing: `trtllm_request_error_total`, `trtllm_kv_cache_hit_rate`, `trtllm_prompt_cache_hit_tokens_total` (1.4), `trtllm_num_requests_completed_total`, `trtllm_spec_decode_num_draft_tokens_total` and its accepted twin, `trtllm_spec_decode_acceptance_length`, `trtllm_gpu_memory_usage_bytes` (the whole device's `mem_get_info`, on a GB10 the unified pool with every other process in it), the `*_config_info` gauges, `request_decode_time` and `request_inference_time`.

## Traps

1. **Tokens and requests are counted when a request finishes.** Before the first request finishes, the request and token counters are absent altogether. There is no in-flight token source on the Prometheus route, and the JSON `/metrics` is off limits, so the throughput cannot move while requests generate. A counter delta over the poll would read a request's whole answer as made in that second: on the 1.4.0rc6 capture of twelve 800-token requests, 6078 tok/s live and 4567 tok/s on average, where 9600 tokens took 40 s (240 tok/s). So `FinishedRates` reads the requests that finish in a poll as having run over their mean time in service, the E2E latency less the queue time (the histograms' sum and count deltas), capped at what they took together and widened to the poll for requests shorter than it. Each poll adds to the serving time what its span adds to the spans before it, so time requests shared counts once. The average is the tokens over the serving time. The live rate is the tokens that finished since the span began over the serving time added since: what the engine served while those requests ran, whoever ran beside them.

   A poll reads a finish up to a poll late, which the rates allow for. A finish read less than a poll after the span began is taken to have happened before it, as the last request of a client that sends one after another did, or the request whose slot a queued one took; its tokens are not counted in the span. And an overlap with the last finish shorter than a poll is not taken for shared time, while such overlaps add up to less than a poll. Without the two, one client sending 5 to 9 s requests back to back, served 40 tok/s, read more than 10 % high at 16 of 36 finishes, up to 2.3 times; with them every finish reads 40.

   Replayed on the 1 s captures (`trtllm_series.tsv`) against the capture's own clock, the tokens finished between two finish polls over the seconds between them: one 1500-token answer reads 38.9 tok/s (38.0); twelve requests against eight slots read 325 tok/s as the eight finish (320) and 165 as the four that waited do (160) on 1.4.0rc6, 319 (305) and 162 (162) on 1.3.0, and 246 and 241 on average (240 and 235). Read over the E2E latency alone, the four that waited read 245 and 241: twelve requests' tokens over the time they waited too. Twelve MTP requests on four slots, finishing a second or two apart, average 48.7 tok/s (48.6); live they read 48 to 49 as the last request of each batch finishes and through the third batch, and from 25 up before: a request that finishes cannot see the others of its batch still running, so the rate reads low until they finish. A scrape that falls between a request's latency and its tokens reads as a poll that saw nothing finish. The tokens are read once both are there.

   Between finishes, each poll reads the live rates of the last finish. Without that, the tile flickered: on the Spark, one 38 s answer read 0.0 tok/s for 39 polls and 38.8 for one. The held rates end in one of two ways. Where the gauges are live (trap 2), they end on the first poll that shows no request running or waiting. On 1.3.0 or an unknown version, they end once no finish has come for as long as the last finish's requests ran, plus one poll, because a poll reads a finish up to a poll late. Replayed on the captures, no poll between two finishes reads 0. The lone 1.3.0 answer reads 38.9 tok/s for 39 s after it ends, then 0. On 1.4.0rc6 the lone answer reads 0 on the poll after its finish. A request's own rate is unknown until it finishes, so the tile reads 0 before the first finish and after the held rates end. On 1.3.0, a request that runs more than a poll longer than the one before it reads 0 for the difference. One client sending 5 to 9 s requests back to back reads 0 on 16 of 209 polls between finishes, and on none where the gauges are live. Held rates are not samples, so the averages do not change.
2. **1.3.0's iteration gauges are stale.** Its collector wakes at startup and when a request finishes, then logs the queued iterations; between finishes the gauges hold the last finished request's iteration. Measured: `trtllm_num_requests_running` stuck at 4 for a minute after a load run ended, and `trtllm_num_requests_waiting` never above 0 with four requests queued. From 1.4.0rc5 the loop wakes at least once a second (`_iteration_stats_poll_interval = 1.0` in `tensorrt_llm/serve/openai_server.py`; rc3 and rc4 set it only for a multi-frontend launcher, rc1 and rc2 not at all), and 1.4.0rc6 was measured live: 8 running and 4 waiting at once. So running, waiting, KV cache use and request slots are declared only when `/version` is 1.4.0rc5 or newer and the scrape carries them; an unknown version declares none.
3. **Iteration counters lose data on 1.3.0.** `trtllm_num_requests_completed_total`, `trtllm_spec_decode_num_draft_tokens_total` and its accepted twin sum per-iteration stats over the newest 1000 iterations the executor keeps. Requests come from `trtllm_request_success_total` and speculative decoding from the per-request `token_position` counters. On the MTP capture: 6182 drafted per request against 6191 per iteration.
4. **`trtllm_spec_decode_acceptance_length` is one iteration's value**, 1 + accepted/drafts. The dashboard's mean acceptance length is accepted per draft round over the retained window, from the counters.
5. **`trtllm_kv_cache_hit_rate` counts reused blocks since start**, not prompt tokens (0.095 on the 1.4.0rc6 prefix capture). 1.4's `trtllm_prompt_cache_hit_tokens_total{cache_level,cache_tier}` counted 10 where the API's `usage.prompt_tokens_details.cached_tokens` counted 840; `trtllm_prompt_cached_tokens_total` counted 850 over the run, matching the API. The prefix cache rate comes from the last.
6. **`pid` on gauges.** One frontend writes one series per figure, read as it is. Several frontends (`--num_serve_frontends`) would each write their own, which the dashboard would add up (running, waiting, slots) or average (KV cache); whether they split a figure or repeat it is unverified, and a process that exited keeps its last series.
7. **Histogram populations differ**: TPOT skips single-token answers, TTFT and E2E skip a request with a missing timestamp, queue time includes zeros. `total_requests` is never read off a histogram count. Bucket bounds are configurable (`prometheus_metrics_config`); retention restarts a distribution whose bounds change.

## Detection

- **Process**: `trtllm-serve` by any path, its `serve` subcommand, an interpreter running its console script (`python3 /usr/local/bin/trtllm-serve`, the form a running server has) or `-m tensorrt_llm.commands.serve`, each behind `sudo` too. Not `trtllm-bench`, `trtllm-eval`, `trtllm-build`; not the `disaggregated`, `disaggregated_mpi_worker`, `mm_embedding_serve` or `embeddings` subcommands; not a `--grpc` server; not behind a launcher (`mpirun`, `srun`, `trtllm-llmapi-launch`, `ssh`, `docker exec`). Listening on `--port` (8000), at `--host` (`localhost`); the model is the positional argument, before or after the options, `--served_model_name` over it, a local directory named by its basename.
- **Container**: a command running `trtllm-serve`, also behind `/opt/nvidia/nvidia_entrypoint.sh`, is a strong signal. NVIDIA's image (a repository naming `tensorrt-llm` or `tensorrt_llm`) and a name containing `trtllm`, `tensorrt-llm` or `tensorrt_llm` are weak: a `trtllm-serve` process must show in `docker top`. Triton's `tritonserver:<x>-trtllm-python-py3` names it only in its tag and is not matched.
- **Probe**: `/health` answers 2xx and `/v1/models` lists a model owned by `tensorrt_llm`. When `/v1/models` answers 401 or 403, an empty `/health` and a `/prometheus/metrics` that is not a 404 stand in; a keyed server with its metrics off is then not identified. vLLM's probe cannot tell TensorRT-LLM's empty `/health` from its own, which is harmless: a candidate is probed as vLLM only when its command or image says vLLM. llama.cpp's, Hibana's, infernix's and Basalt's probes reject it.

## Fixtures

In `src/engines/fixtures/`, bodies verbatim but for the series:

| File | What |
| --- | --- |
| `trtllm_version.json`, `trtllm_rc6_version.json` | `/version` of 1.3.0 and 1.4.0rc6 |
| `trtllm_v1_models.json` | `/v1/models` |
| `trtllm_metrics_fresh.txt` | 1.3.0 before any request: no request or token counters, no histograms |
| `trtllm_metrics_generating.txt` | 1.3.0 with one request generating |
| `trtllm_metrics_idle.txt` | 1.3.0 a minute after a load run, `num_requests_running` still 1 |
| `trtllm_metrics_iter_stats_off.txt` | 1.3.0 launched without `enable_iter_perf_stats` |
| `trtllm_metrics_off_404.json` | `/prometheus/metrics` launched without `return_perf_metrics` |
| `trtllm_metrics_mtp.txt` | 1.3.0 serving MTP drafts |
| `trtllm_rc6_metrics_busy.txt` | 1.4.0rc6, 8 running and 4 waiting |
| `trtllm_rc6_metrics_prefix.txt` | 1.4.0rc6 after a repeated 841-token prompt |
| `trtllm_proc_serve.cmdline`, `trtllm_rc6_proc_child.cmdline` | the server's argv and one of 1.4.0rc6's children's |
| `trtllm_docker.json` | the container's inspect, trimmed |
| `trtllm_series.tsv` | not a body: the token, E2E, queue time and request counters of the 1 s scrapes of four runs (one 1500-token answer on 1.3.0, twelve requests on eight slots on 1.4.0rc6 and on 1.3.0, twelve on four slots with MTP on 1.3.0), the rate replay's input |

## What spark-dashboard reads

Per poll, `GET /prometheus/metrics`. Per engine session, and again after a restart, `GET /version` and `GET /v1/models`. For health, `GET /health`. Nothing else. TensorRT-LLM has no `--demo` simulator.
