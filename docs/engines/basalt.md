# Basalt engine: discovery notes

Discovery for adding [Basalt](https://github.com/jesdga95/basalt) (MIT, C++/CUDA inference engine with a Python HTTP front end) as a spark-dashboard engine. Captured 2026-12-10 against an instance on a DGX Spark. The adapter is `src/engines/basalt.rs`; [what it reads](#what-spark-dashboard-reads) is at the end.

Source citations are paths in the Basalt repo at `v0.7.2-1-g106f3f239`. That is tag `v0.7.2` plus one local commit (expert-map activity for experts held in VRAM, upstream PR #2197). The commit touches only C++ kernels and `serve/web/app.{js,css}`. Every `serve/*.py` file cited here matches stock v0.7.2.

## The running instance

| Item | Value |
| --- | --- |
| Version | `0.7.2` (`/props` `basalt.version`, `/metrics` `engine.version`). `engine.commit` reads `c696074aa1-dirty`: the custom binary was built from a dirty tree at the v0.7.2 tag. |
| Listener | `0.0.0.0:8000`, owned by the **Python** process, not the C++ binary |
| Model | alias `qwen4-35b-a3b`, file `Qwen4-35B-A3B-NVFP4.basalt`, quant `NVFP4`, KV `int8`, max context 524288, 8 request slots |
| Auth | `--api-key-file` is set. Every data route needs `Authorization: Bearer <key>` or `x-api-key: <key>` (`serve/handler.py:491`). Only `/health`, `/api/health`, `/`, `/api-monitor`, `/web/*`, `/fonts/*`, `/api/extra/version` and `OPTIONS` are open. |
| Config | No `basalt_config.json`. Everything is CLI flags in a systemd user unit that runs `bin/basalt serve ...`. No `--totals-file` or config file is given, so totals reset on restart (`serve/totals.py:21`). |
| Defaults | `--host 127.0.0.1`, `--port 8080` (`serve/config.py:661,667`). This instance overrides both. |
| Side car | A local nginx container re-exposes `/`, `/health` and `/api/state/stream` without a key (it injects the key). It holds up to 4 of the 8 state-stream slots. Everything else there answers 403. |

### Process layout

```
python  (pid A)  .venv/bin/python -m serve.server --engine-bin .../bin/basalt --model X.basalt --alias NAME --port 8000 --api-key-file F ...
basalt  (pid B, child of A)  bin/basalt --serve --model X.basalt --kv int8 --max-context N --max-running 8 --gpu 0 ...
```

`bin/basalt serve` execs `python -m serve.server --engine-bin <exe>` (`src/program/cli/serve.cpp:64`). The Python server spawns the binary with `--serve` and talks to it over stdin/stdout lines (`INFO k=v`, `READY`, `PP`, `XSLOT`, `XMAP`, `XGAP`, `DONE`; see `serve/engine/process.py:1-60` and `serve/engine/console.py:1-15`). The C++ process opens no port.

## Routes

All routes live in one `BaseHTTPRequestHandler`, `serve/handler.py`. The path is normalised by `request_path` (`handler.py:110`): query and trailing slash are dropped, and `/v1/v1/messages` is aliased to `/v1/messages`. Responses are HTTP/1.0. SSE ends by closing the connection.

### GET

| Path | Auth | Response | Source |
| --- | --- | --- | --- |
| `/health`, `/api/health` | none | JSON `{status:"ok", service:"basalt", model, max_context, images, api_key, loaded, loading, percent, swap}`. 503 + `Retry-After` with `status:"starting"` and `startup` while models register. | `handler.py:597` |
| `/metrics` | key | Content-negotiated. JSON by default: the full stats document below. Prometheus 0.0.4 text with `?format=prometheus` (also `prom`, `openmetrics`) or `Accept: text/plain` ranked at or above `application/json` (`serve/prometheus.py:79`). `?model=NAME` picks one model, 404 if unknown. | `handler.py:552` |
| `/api/state/stream` | key | SSE, `event: state` + `data: <JSON>`. Each frame is `/metrics` JSON plus a `slots` array (the `/slots` rows). Server-wide cap of 8 concurrent streams, 503 beyond. | `handler.py:587`, `serve/util/ui_state.py:39,70` |
| `/status` | key | JSON of the shown model's current or newest request: `busy, queued, phase, prompt_tokens, generated, path, api, model, slot, reused, max_tokens, tail, elapsed_s, tokens_per_s, tokens_per_s_mean, ...`. `tail` is the last 600 chars of the answer being written. | `handler.py:607` |
| `/v1/status` | key | JSON: `service, model, loaded, loading, asleep, engine` (version), `started, uptime_s, context{native, elastic_kv_ceiling}, concurrency{serving, running, queued, preempted, preemptions}, activity{requests, in_flight, last_request_at}, last_timings` (llama.cpp `timings` shape), `vram, machine{gpu, ram}, models, swap, startup` | `handler.py:651`, `serve/service.py:1257` |
| `/slots` | key | JSON array, one row per slot (llama.cpp-like plus Basalt fields). `[]` when not loaded. | `handler.py:646`, `service.py:1055` |
| `/props` | key | llama.cpp `/props` shape plus `basalt:{version, capabilities}`, `build_info:"basalt 0.7.2"`, `total_slots`, `model_path` | `handler.py:643,917` |
| `/v1/models`, `/models` | key | `{object:"list", data:[...], models:[...]}`. Rows: `id, object, created, owned_by:"basalt", source, status:{value: loaded\|unloaded\|loading\|failed}, asleep, meta:{n_ctx}, architecture`, and `parked_mib` with a park cache | `handler.py:635`, `serve/router.py:182` |
| `/v1/models/{id}`, `/models/{id}` | key | one row, OpenAI-style 404 if absent | `handler.py:640,1042` |
| `/api/monitor[?id=]` | key | Request monitor: `{requests:[...100 max], in_flight, capacity}` holding prompts, reasoning and answers. Never ingest it. | `handler.py:543`, `serve/monitor.py:330` |
| `/api/logs[?after=&limit=]` | key | `{lines:[{id,t,src,lvl,msg}], last}` | `handler.py:581,1003` |
| `/api/logs/stream` | key | SSE `event: logs`, server-wide cap of 8 | `handler.py:584`, `serve/api/logs.py:7` |
| `/` | none | dashboard HTML (`serve/web/index.html`) | `handler.py:590` |
| `/api-monitor` | none | monitor page HTML. It is inert without the key. | `handler.py:535` |
| `/web/<file>`, `/fonts/<file>.woff2` | none | static assets | `handler.py:518,504` |
| `/api/extra/version` | none | `{"result":"KoboldCpp","version":"1.122.1-basalt-raw"}` (Kobold compatibility) | `handler.py:633` |
| POST-only paths | none | 405 `Allow: POST` | `handler.py:656` |
| unserved OpenAI families (`/v1/embeddings`, `/v1/audio`, ...) | key | 501 | `handler.py:59,660` |

### POST (every POST needs the key, `handler.py:668`)

| Path | Purpose | Source |
| --- | --- | --- |
| `/v1/chat/completions` | OpenAI chat. The streamed final chunk and non-streamed body carry a llama.cpp-style `timings` object. | `handler.py:845` |
| `/v1/completions` | OpenAI text completion | `handler.py:847` |
| `/v1/responses` | OpenAI Responses, stateless. `/v1/responses/*` answers 404. | `handler.py:843,718` |
| `/v1/messages`, `/v1/messages/count_tokens` | Anthropic Messages | `handler.py:856,858` |
| `/tokenize`, `/detokenize`, `/apply-template` | llama.cpp tokenizer routes | `handler.py:860-865` |
| `/api/v1/generate`, `/api/extra/generate/stream`, `/api/extra/tokencount` | KoboldCpp routes | `handler.py:849-851` |
| `/v1/answer_now` | end a request's thinking early | `handler.py:793` |
| `/load`, `/unload`, `/v1/load`, `/v1/unload`, `/models/load`, `/models/unload`, `/sleep`, `/wake` | model lifecycle. Same-origin + JSON only (`OWN_PAGE_ROUTES`, `handler.py:72`). | `handler.py:681-751` |
| `/api/pricing`, `/api/totals-reset`, `/api/monitor/clear`, `/v1/vram`, `/v1/trace` | dashboard controls. Same-origin + JSON only. | `handler.py:679,753,779,802,812` |

`OPTIONS` answers 204 with CORS headers and no auth (`handler.py:449`).

## The stats document (`GET /metrics`, JSON)

Built by `Router.metrics` (`serve/router.py:219`) over `Service.metrics` (`serve/service.py:1156`). The SSE frame is the same document with `include_slots=True`. Counters run since server start. Gauges are instantaneous. Every rate is computed by the Python server, not the engine, unless noted.

| Field | Meaning | Unit / kind | Source |
| --- | --- | --- | --- |
| `live.state` | `generating` if any slot is decoding; `reading` if busy and none decoding; else `loading`, `unloaded`, `asleep`, `idle` | enum | `service.py:1170-1182` |
| `live.tok_s` | Decode rate summed over all running requests. Per request, it takes `(generated_newest - generated_oldest) / dt` over (time, generated) samples within the last 2 s (`RATE_WINDOW_S`). With under 0.25 s of samples it falls back to `generated / time since first token`. `null` unless `state == generating`. | tok/s, gauge, 2 s window | `service.py:1002-1022`, `:72,81` |
| `live.prefill_tok_s_mean` | The engine's own mean read rate over the newly read (non-cached) tokens of the prompt being read, from `PP`/`PL` lines. `null` when not busy. It is **not reset** between requests or when the read ends: while a request generates it still shows its finished read's figure (measured: 7634.3 with two requests generating), and early in a new read it shows the previous read's (measured: 6351.7 at the start of a read, matching the prior request's 6352.4). A read beside decoding slots sends no progress line until its chunk ends (`engine/process.py:1150`, `src/program/serve/session_engine.cpp:2196`), and on this instance a read alone sent none until it ended either, so the figure does not move during a read (measured: unchanged through a 1 s read of 8,024 tokens). | tok/s, gauge | `service.py:1191`, `engine/process.py:1206,1404` |
| `live.slots.{total, active, queue_depth}` | slots (`--max-running`), requests holding a slot, requests waiting for one | count, gauge | `service.py:1038-1047` |
| `live.queued`, `live.queue[]` | waiting requests (this model's plus router turns), each `{api, model, prompt_tokens, waited_s}` | count / s | `router.py:236-241` |
| `live.prompt_tokens`, `generated`, `elapsed_s`, `phase` | the newest running request. `phase` is free text: `reading the prompt`, `thinking`, ... | tokens / s | `service.py:1185-1190` |
| `live.load` | `{kind: weights\|wake, percent, gib}` while loading | % / GiB | `service.py:441` |
| `engine.*` | The engine's `INFO k=v` facts as strings or ints: `version, commit, quant, kv, context, batch_slots, continuous` (1 = continuous batching), `spec, mtp_max` (speculative draft settings), `expert_slots, expert_cache_mib, ram_experts_mib, arena_mib, vram_free_mib, kv_room, running, preempted, preemptions, elastic_kv_ceiling, ...` | mixed | `service.py:1192-1198`; for qwen4exp `src/models/qwen4exp/serve/qfn_commands.cpp:210-243` |
| `engine.expert_total` | every routed (layer, expert) pair. 10240 here (40 x 256). | count | `service.py:1193` |
| `engine.expert_slots` / `expert_cache_mib` | expert slots / MiB of the GPU expert cache, summed over cards. Equal to `expert_total` means every expert is GPU-resident. | count / MiB, gauge | `qfn_commands.cpp:213-219` |
| `engine.ram_experts_mib` | experts held in host RAM: the pinned copy, or the CPU arena of all of them; 0 when read from the file | MiB, gauge | `qfn_commands.cpp:238-240` |
| `engine.vram_free_mib` | `cudaMemGetInfo` free | MiB, gauge | `qfn_commands.cpp:212` |
| `engine.spill` | `{experts, total, bytes}` of experts living only in the pack file; `null` when none | count / bytes | `service.py:2656` |
| `requests[]` (newest first, 12 max) | finished requests: `id` (`r_NNNN`), `path, slot, time` (start, epoch s), `duration_s, finish` (`stop\|length\|cancel\|error\|disconnect`), `prompt_tokens, reused` (prefix-cache tokens), `output_tokens, prompt_ms, decode_tok_s` (engine `generated / decode_ms`), `ttft_s, hit_rate, pcie_share, ssd_share, drafts_offered, drafts_accepted, draft_len` | per request | `service.py:2311-2322` |
| `best.decode` / `best.prefill` | fastest decode (at least 256 output tokens) and fastest read (at least 4096 newly read tokens) since the engine started | tok/s | `service.py:1232-1246` |
| `totals` | cumulative since `since` (epoch s): `requests, prompt` (prompt tokens incl. reused), `reused, written` (output tokens), `prompt_ms, decode_ms, cost_usd` | counters | `service.py:2290-2294`, `:1166` |
| `experts_map` | `null` before the engine's first `XMAP` line. In v0.7.2 a **640-cell sample** of the `total` pairs, not per layer. Later versions send another map, see [below](#the-expert-map-since-v073). Cell i is pair `(2i+1)*total/1280`, i.e. every 16th pair (`include/basalt/core/expert_map.hpp:19,31`). `tier[i]` is the home: 0 VRAM, 1 peer card, 2 RAM, 3 file. `routed[i]` is lookups/s over about the last 1 s of `XMAP` lines (0 after 2.5 s without lines). `recent[i]` is a lookup count decaying by 0.85 per second. Layer = pair / n_expert, but n_expert is not in the payload. | enum / lookups/s / count | `engine/console.py:177-260` |
| `gaps` | decode-gap warnings: `counts{window_gpu, cpu_offload, kv, emit, idle, command, other}` (over-`bar_ms` gaps, counters), `gap_max_ms`, `slots{n: last gap ms}`, `decode_busy_s` + `decode_tokens` (engine time and tokens of decode windows only; their ratio is the engine-side decode rate), `engine_start` | counters / ms / s | `engine/console.py:270-287` |
| `conversation` | `{parked, bytes, evictions, refused}` conversation cache, empty when off | gauge / counter | `service.py:1209` |
| `hardware.gpus[]` | NVML, sampled every 1 s: `util` (%), `temp` (C), `power` (W), `mem_used`/`mem_total` (bytes), `sm_clock` (MHz), PCIe fields, plus `expert_slots`, `vram_parts{experts, kv, other}` | gauge | `serve/util/telemetry.py:158-190`, `engine/console.py:355-372` |
| `hardware.ram_used` / `ram_total` | psutil `total - available` / `total` | bytes, gauge | `telemetry.py:339` |
| `hardware.ram_parts` | `{experts: min(ram_used, ram_experts_mib), page_cache, other: ram_used - experts}`. Page cache is outside `ram_used`, so parts add up to `ram_used + page_cache`. | bytes | `engine/console.py:378-382` |
| `history` | the last 60 one-second samples of `tok_s`, `prefill_tok_s_mean`, `slot_tok_s[slot][]`, and per GPU `util, power, temp, mem_used, pcie_*` | per-second series | `telemetry.py:260-261,373-383` |
| `models`, `swap`, `startup` | model list (as `/v1/models`), a swap under way, start-up checks | | `router.py:243` |

`/slots` rows (`service.py:1108-1135`): `id, n_ctx, is_processing, state` (`idle|prefill|decoding|preempted`), `tok_s` (same 2 s window, per slot), `generated, prompt_tokens, prefill_done` (`null` until the read reports; measured `null` at 4 Hz through a whole 2 s read of 15,735 tokens, then the full prompt), `reused, ttft_s, ctx_used, draft_len, drafts_offered, drafts_accepted, accept_pos[]` (acceptance by draft position), `accept_hist`, `hit{vram, peer, cpu, lookups_s, peer_s, ram_s}`.

### Two TTFTs

- `requests[].ttft_s` and the `/slots` `ttft_s` run from when the request **took its turn** to its first token. They exclude queue wait (`service.py:1818,2300`).
- Prometheus `basalt_time_to_first_token_seconds` runs from **HTTP arrival** to first token, so it includes the queue (`service.py:2304`, `handler.py:841`).

### Prometheus series (`/metrics?format=prometheus`)

`serve/prometheus.py:170-358`. Model-labelled `model_name`:

- Gauges: `basalt_requests_running`, `basalt_requests_waiting`, `basalt_model_state{state}`, `basalt_decode_tokens_per_second` (= `live.tok_s`, 0 when not generating), `basalt_prefill_tokens_per_second` (= `live.prefill_tok_s_mean`, so stale while generating, and 0 where that is `null`), `basalt_max_context_tokens`, `basalt_experts`, `basalt_experts_spilled[_bytes]`, `basalt_decode_gap_last_ms{slot}`, `basalt_decode_gap_max_ms`, `basalt_gpu_expert_slots{gpu,name}`, `basalt_gpu_memory_part_bytes{part}`, `basalt_conversation_cache_{parked,bytes}`.
- Counters: `basalt_prompt_tokens_total`, `basalt_generation_tokens_total`, `basalt_prefix_cache_{hit,query}_tokens_total`, `basalt_requests_finished_total{finished_reason}`, `basalt_draft_tokens[_accepted]_total`, `basalt_draft_position_{offered,accepted}_total{position}`, `basalt_prompt_seconds_total`, `basalt_decode_seconds_total`, `basalt_engine_decode_{busy_seconds,tokens}_total`, `basalt_decode_gaps_over_bar_total{cause}`, `basalt_expert_lookups_total{tier}` (only once lookups are seen), `basalt_conversation_cache_*_total`.
- Histograms: `basalt_time_to_first_token_seconds`, `basalt_request_duration_seconds`, `basalt_time_per_output_token_seconds` (buckets at `prometheus.py:12-14`).
- Host, unlabelled by model: `basalt_gpu_{utilization_ratio,temperature_celsius,power_watts,memory_used_bytes,memory_total_bytes}`, `basalt_ram_{used,total}_bytes`, `basalt_ram_part_bytes{part}`.

Prometheus counters are **process lifetime**, not engine lifetime. `basalt_prompt_tokens_total` and friends read `totals`, which survive engine restarts and are persisted when a totals file is configured.

## How Basalt's own dashboard computes what it shows

`serve/web/app.js`. It reads `/api/state/stream` over `fetch` (not `EventSource`) with the Bearer key, reconnecting every 2 s (`app.js:1041-1075`).

- Decode number: `live.tok_s` while `state == generating`, else the newest `requests[].decode_tok_s` (`app.js:176-182`). The chart plots `history.tok_s`.
- Prefill number: `live.prefill_tok_s_mean` while `reading`. Otherwise it is `(prompt_tokens - reused) / (prompt_ms/1000)` of the newest request that read at least 512 new tokens (`app.js:160-168,193-199`).
- RAM bar: `ram_parts.experts`, `ram_parts.other`, and `ram_total - ram_used` (`app.js:773-775`). The VRAM bar uses `vram_parts` and `mem_total`.
- "Experts in VRAM": `engine.expert_slots` of `engine.expert_total` (`app.js:778`).
- Expert map: `experts_map.tier` for colour and `routed` for glow (`app.js:269-274`). Later versions colour a cell by `recent` and heat it by `routed`, against the map's 30th and 97th percentile.

The server publishes a frame whenever its change key moves (checked every 0.1 s) and at least once a second (`ui_state.py:39-59`). Measured: 6 frames in 5 s idle and 14 frames in 10 s across 3 requests.

## The expert map since v0.7.3

Read off the source of v0.12.0 (`include/basalt/core/expert_map.hpp`, `serve/engine/console.py`, `serve/service_status.py`), not captured. `experts_map` has a `kind`:

- `experts`: `min(total, 576)` cells. Cell c is the **sum** of the pairs from `c*total/576` up to `(c+1)*total/576`, so the map holds every expert. `routed` and `recent` are rates and counts as before, of the whole cell. They move also when every expert is in VRAM.
- `weights`: a dense model. `total` is the bytes of its layers, `tier` says where they are, and every count is 0.

## GB10 unified-memory caveats

- NVML returns no memory figures on GB10. `hardware.gpus[0].mem_used`/`mem_total` and `/v1/status` `machine.gpu.used_mib` are `null` (measured). So `vram_parts` is `null` too, and no `basalt_gpu_memory_*` series is emitted.
- `engine.vram_free_mib` is `cudaMemGetInfo`, which on GB10 reports system memory. Measured 59917 MiB, against `ram_total - ram_used` = 56782 MiB in the same snapshot. Inferred: Basalt's "VRAM free" overlaps system RAM.
- The GPU expert cache (`expert_cache_mib` 17282, all 10240 experts) and the host expert copy (`ram_experts_mib` 17969, shown as `ram_parts.experts`) are two allocations in the same LPDDR5X pool. Inferred from the source, not measured: about 34 GiB of expert bytes in total.
- `ram_used` (psutil) already includes the CUDA allocations, so `ram_parts.other` contains the GPU cache, KV and weights. Never add a Basalt "VRAM" figure to its RAM figure.
- On stock v0.7.2, `experts_map.routed` stays 0 when every expert is in VRAM, so the Expert activity panel looks idle while the model serves. v0.7.3 fixes it. The dashboard does not guess. This instance runs the patched build, where it moves (measured: a sum of 0 idle, up to 728 lookups/s while decoding).

## Detection signals

- **Process**: the listener is `python -m serve.server` with `--engine-bin <path>/basalt` (comm `python`). Its child is the binary `basalt` with `--serve` (comm `basalt`). The `--port`/`--host` flags are on the Python command line. `bin/basalt serve ...` is the launcher form and execs away.
- **Default port**: 8080 (`config.py:667`). Here it is 8000, which collides with vLLM's default.
- **Unauthenticated, unique**: `GET /health` returns JSON with `"service": "basalt"` and an `api_key` boolean. This is the cheapest probe and needs no key.
- **Keyed**: `/props` has a `basalt` object and `build_info: "basalt X"`. `/v1/models` rows have `owned_by: "basalt"`. `/v1/status` has `service: "basalt"`. Prometheus series are named `basalt_*`.
- **No-key refusal**: 401 `{"error":{"type":"authentication_error","message":"missing or wrong API key"}}`. That differs from infernix's `invalid_api_key` code, so `infernix::identify` will not claim it.
- **Traps**: `/api/extra/version` claims `KoboldCpp`. `/props`, `/slots` and `/tokenize` mimic llama.cpp, but there is no `Server: llama.cpp` header (it is `BaseHTTP/0.6 Python/3.12`). vLLM's probe (`GET /health` is 200) and llama.cpp's header-less fallback (`/health` `{"status":"ok"}`) would both accept Basalt, so both refuse a `/health` that names `basalt`.

## What spark-dashboard reads

Detection needs no configuration. A host process is the Python server running `serve.server` with an `--engine-bin` that names `basalt` (behind `sudo` too), or `basalt serve`; its child `basalt --serve` opens no port and is not an engine of its own. A container counts when its command runs `basalt serve`, or when it is named like Basalt and shows that server among its processes. The port is `--port`, else 8080; there is no environment variable for it. A candidate is confirmed only by `GET /health` naming `basalt`, which needs no key, so an unpinned `SPARK_DASHBOARD_ENGINE_URL` with its `_ENGINE_API_KEY` is recognised as Basalt too. Its key reaches the server detection finds when the URL names the same scheme, host and port; `localhost`, `127.0.0.1` and `[::1]` count as one host, so a key given for `http://127.0.0.1:8000` holds for the server found as `http://localhost:8000`.

Health and model come from the open `/health`: 200 is running, or loading while it says `loading`; 503 `starting` is loading. Each poll then makes up to three keyed requests:

1. `GET /metrics`: the JSON stats document, for the model the server shows (`engine.model`), its request slots, its GPU expert cache and the experts' host-RAM copy, the map of the experts (`experts_map`), its read rate (`live.prefill_tok_s_mean`) and its request total (`totals.requests`). A 401/403 here is the "authentication required" state; health and model still show. A document naming another model than the one the poll is for (a swap not yet resolved) ends the poll: nothing of it is retained, and the model is resolved again, as after a restart.
2. `GET /metrics?format=prometheus&model=<engine.model>`: the counters, gauges and histograms below.
3. `GET /slots`, only while `basalt_requests_running` is above 0: Basalt adds a request's tokens to its counters when the request finishes, so the live decode rate adds what the running requests have generated so far (`generated`), and a slot in `prefill` says a read is running.

It never reads `/api/state/stream` (one of eight server-wide slots), `/api/monitor`, `/status` (its `tail` is answer text), `/api/logs` or the logs.

| `EngineMetrics` field | Source | |
| --- | --- | --- |
| `tokens_per_sec` | per-poll rate of `basalt_generation_tokens_total` plus the running requests' `/slots` `generated` | derived |
| `prompt_tokens_per_sec` | stats `live.prefill_tok_s_mean`, Basalt's own read rate, at a poll where it moved since the last poll, which saw it too: a read reported in between. While a read runs that has not reported, none; with no read running, 0. A figure that has not moved may be the read before's, so it is never shown. The prompt counter is no rate: it moves when a request finishes, by its whole prompt (measured: 37,849 tok/s from it at a read's end, against reads of 5,120 to 8,095 tok/s) | native |
| `avg_tokens_per_sec` | the tokens of finished requests over the time they decoded (`basalt_decode_seconds_total`), on every route; time that requests shared counts once (`finished_rates.rs`). It moves when a request finishes. The per-poll rates are no samples for it: a request starts and ends partway through a poll, which made their mean read 5 to 16% low. Nor is `basalt_engine_decode_tokens_total` over `_busy_seconds_total`: those leave out each solo request's first window, drafting and writes | derived |
| `avg_prompt_tokens_per_sec` | the mean of the per-poll prompt rates above zero since the model's retention began: one sample per poll a read reported at, so about one per read, more for a long read that reports as it goes | derived |
| `total_generation_tokens`, `total_prompt_tokens` | the token counters, retained | native |
| `active_requests`, `queued_requests` | `basalt_requests_running`, `basalt_requests_waiting` | native |
| `total_requests` | stats `totals.requests`, retained: every request finished on any route. `basalt_requests_finished_total` is not used, since raw completions never reach it ([below](#raw-completions-have-no-latencies)). Warmup counts requests by the same total | native |
| `request_slots` | stats `live.slots.total` | native |
| `prefix_cache_queries_total` | `basalt_prefix_cache_query_tokens_total` | native |
| `prefix_cache_hit_rate` | hit tokens / query tokens | derived |
| `spec_decode_draft_tokens_total`, `spec_decode_accepted_tokens_total` | `basalt_draft_position_{offered,accepted}_total`, positions summed | native |
| `spec_decode_drafts_total` | position 1's offers: one per round that drafted | derived |
| `spec_decode_acceptance_rate`, `_live`, `spec_decode_mean_acceptance_length` | accepted / offered, the same between two polls, accepted / rounds | derived |
| `ttft_ms`, `ttft_percentiles`, `ttft_buckets`, `ttft_goodput_pct` | `basalt_time_to_first_token_seconds` (arrival to first token, queue included) | native |
| `per_request_prompt_tps` | (`basalt_prompt_tokens_total` − `basalt_prefix_cache_hit_tokens_total`) / `basalt_prompt_seconds_total`: Basalt's own read rate over every finished request, one population (`totals`). Not vLLM's prompt tokens over TTFT seconds ([ADR-0004](../adr/0004-engines-declare-what-they-report.md#amendment-request-slots-and-expert-placement)) | derived |
| `e2e_*` | `basalt_request_duration_seconds` | native |
| `tpot_*` | `basalt_time_per_output_token_seconds` | native |
| `per_request_tps` | 1000 / mean TPOT | derived |
| `experts_total` | `basalt_experts` | native |
| `experts_on_gpu` | `basalt_gpu_expert_slots`, every GPU summed | native |
| `expert_gpu_cache_mib` | stats `engine.expert_cache_mib` (the scrape's `basalt_gpu_memory_part_bytes` is absent on GB10) | native |
| `expert_host_ram_mib` | stats `engine.ram_experts_mib`; none when absent (the scrape's `basalt_ram_part_bytes{part="experts"}` reads 0 then, `engine/console.py:381`) | native |
| `expert_activity` | stats `experts_map`: `total`, `routed` and `recent` to a tenth, and `cells`, which is `Sampled` without a `kind` and `Summed` for kind `experts`. None for kind `weights` or another one, for `null`, and for a map whose arrays differ in length or hold anything but counts. `tier` is not read | native |

Not reported: batch size (no tokens-per-step counter), preemptions and swapped requests (stats-only, after the first request, some models only), queue time (TTFT includes it, nothing times it apart), KV cache use, and inter-token latency. Expert placement is declared only once a scrape of the served model serving shows routed experts (`basalt_experts`, read while `basalt_model_state` is idle, reading or generating); a dense model's Experts panel says "not reported". The GPU cache and the host-RAM copy are shown side by side, never summed. Expert activity is declared by each poll whose stats hold a map of experts.

### Raw completions have no latencies

`/v1/completions` and Kobold's `/api/v1/generate` and `/api/extra/generate/stream` run through `Service.run_raw` (`service.py:2373`). It adds the request to `totals` as the chat path does, but never calls `PromStats.record`, the only place that fills `basalt_requests_finished_total` and the three latency histograms. `/v1/chat/completions`, `/v1/responses` and `/v1/messages` go through `Service.run`, which does. The same holds on upstream `main` at `ae0c8f704`. Measured there, one chat request and one completion left `totals.requests` at 2 and each histogram at 1.

| Request | Tokens and average rate | Request total | TTFT, E2E, TPOT and goodput |
| --- | --- | --- | --- |
| chat, responses, messages | yes | yes | yes |
| raw completions | yes | yes | no |

The dashboard does not fill the gap from `requests[]`: that list holds the newest 12 requests, rounds durations to 0.1 s, and times TTFT without the queue. The Latency and SLO goodput panels say how many requests their figures cover instead ("5 of 7 timed").

## Fixtures

Sanitized captures from 2026-12-10 in `src/engines/fixtures/`, only those the tests read: `basalt_health.json`, `basalt_no_key_401.json`, `basalt_v1_models.json`, `basalt_slots_generating.json`, `basalt_metrics_{idle,generating}.json`, `basalt_metrics_{idle,generating}.txt` and `basalt_proc_{server,engine}.cmdline`. Home paths read `/srv/llm`. No key, host name, prompt or answer text appears. The request monitor, log and `/status` captures hold answer text and were not copied.
