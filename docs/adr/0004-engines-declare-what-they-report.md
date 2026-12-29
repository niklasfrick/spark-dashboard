# Engines declare what they report on the metrics contract

**Status:** accepted (2026-10); amended (2026-10, #142): see [The grain is the
tile](#amendment-the-grain-is-the-tile-142); amended (2026-10, #151): see [The
inter-token latency is weighted by
tokens](#amendment-the-inter-token-latency-is-weighted-by-tokens-151); amended
(2026-12, with Hibana support): see [TTFT's tail is a group of its
own](#amendment-ttfts-tail-is-a-group-of-its-own); amended (2026-12, with
Basalt support): see [Request slots and expert
placement](#amendment-request-slots-and-expert-placement); amended (2026-12):
see [Expert activity](#amendment-expert-activity)

Engine types other than vLLM report different subsets of what the engine panels
show: SGLang nearly everything, llama.cpp throughput and means but no
histograms, Ollama no metrics at all (#96). Two rules follow, and both are part
of the metrics contract.

**The backend says, per engine, which metric groups it reports.** The frontend
reads that and holds no table of its own keyed by engine type. What an engine
reports depends on its version and on how it was launched, not only on its type,
and only the backend sees the scrape. A `null` cannot carry it either: `null`
already means "warming up", "not emitted yet" and "feature not configured", and
a panel has to tell those apart from "this engine never reports this" to say
something true.

**A field holds only the quantity it names.** Arithmetic on the engine's own
counters is fine — a rate from a counter, a mean from a sum and a count. A
different quantity standing in for a missing one is not: mean prefill time is
not time to first token, and a count of requests the dashboard happened to
observe is not the engine's request count. An engine that lacks the quantity
does not report the group.

## Considered options

- **A static table in the frontend, keyed by engine type.** Simpler, and what
  the first llama.cpp contribution (#126) built. Rejected because it is a second
  copy of backend knowledge on the far side of the project's only cross-language
  contract, and it is wrong whenever a version or a launch flag changes what an
  engine exposes.
- **Stand-in values behind an "estimated" flag.** Rejected because the stand-ins
  on offer were different quantities, not estimates of the same one. They would
  sit under the same heading as another engine's real figure, and enter the
  **all models** combination as if they were comparable.

## Consequences

- **An engine panel has three empty states, and they read differently.** A
  metric group that is not reported is a placeholder that says so; **metrics
  off** names the launch flag that fixes it; "not yet" stays what it is today.
  None of them is a zero.
- **Some engines look poorer than they could be made to look.** llama.cpp has
  no time to first token, no end-to-end latency and no request count, and its
  latency is a mean that is labelled as a mean, never shown under a percentile
  heading.
- **All models combines only the engines that report the metric**, and says so
  when that is not all of them. An engine with no request count cannot enter a
  request-weighted latency mean, and an engine with metrics off is left out on
  the same terms. The automatic page selection follows suit: it prefers a
  running engine that reports metrics, so a page does not open on an engine with
  nothing to show.
- **Adding or splitting a metric group is a metrics-contract change**, with the
  usual five places to update.

## Amendment: the grain is the tile (#142)

The eight groups first declared were too coarse:
- SGLang reports every latency except time per output token, and has no batch
  size, preemption or swap counter.
- llama.cpp reports only the mean inter-token latency, and no request total.

A field of a reported group left `null` reads `--`, which says "not yet"
again.

**Groups are split until each is all-or-nothing on every engine type, and the
cuts fall where the panels cut tiles.** There are seventeen:
- `Throughput`, `BatchSize`, `ActiveRequests`, `RequestTotal`, `Preemptions`,
  `QueueTime`, `KvCache`, `PrefixCache` and `SpeculativeDecoding`;
- `TtftMean`, `TtftPercentiles`, `E2eMean`, `E2ePercentiles`, `ItlMean`,
  `ItlPercentiles`, `TpotMean` and `TpotPercentiles`.

A rate derived from a latency moves with that latency's mean: per-request
decode throughput with TPOT, and per-request prefill throughput with TTFT. A
percentiles group carries its histogram buckets and the SLO goodput read off
them.

**A tile whose group is not reported keeps its slot and says so, muted, instead
of being left out.** If tiles came and went, a panel's layout would move every
time engine rotation changed the engine. The panel-level placeholder keeps its
slot for the same reason.

**All models combines at this grain** (#130): a figure combines only the
engines that report its group.

### Considered options

- **Per-field exceptions on the coarse groups.** An engine would declare a group
  and list the fields in it that it does not report. Rejected because it is a
  second mechanism, and "reports the group, except…" is no longer what a group
  is.
- **Latency as dimension groups crossed with statistic groups.** That is TTFT,
  E2E, ITL and TPOT crossed with means and percentiles: six groups instead of
  eight. Rejected for two reasons:
  - Its groups would be factors rather than sets of metrics. A figure would be
    reported only when two groups both are.
  - It assumes an engine reports the same statistics for every latency it has,
    and nothing guarantees that.

## Amendment: the inter-token latency is weighted by tokens (#151)

All models weighted every latency by request count, and llama.cpp counts no
requests. Beside vLLM, a host's inter-token latency read as vLLM's alone ("1 of
2 engines"); llama.cpp on its own read nothing, though its mean inter-token
latency is the one latency it reports.

**A combined latency is weighted by what it is measured per.**
- Time to first token, end-to-end latency, time per output token and queue time
  are per request, and stay weighted by the request count. An engine enters
  them with the latency group and `RequestTotal`.
- The inter-token latency is per token. Its mean, its percentiles and the SLO
  goodput read off them are weighted by the tokens each engine generated. An
  engine enters with the latency group and `Throughput`, which every engine
  that reports the latency also reports. No request count is needed.

**The token counters count from the warmup baseline on every engine.** vLLM and
SGLang already did. llama.cpp reported its lifetime counters and now counts
from the baseline it takes on its first scrape, for prompt and generated tokens
alike. The weight then covers the same window as the latency it weights. Rates
come from the counter's deltas and do not change. `total_requests` stays a
lifetime count. ([ADR-0005](./0005-cumulative-figures-are-retained-per-model.md)
overturns this line: `total_requests`, like every other counter-derived figure,
counts per model from `retained_since`, which puts the request weight on the
window of the latencies it weights.)

### Consequences

- **On a vLLM-only host the combined inter-token latency shifts** from a
  request-weighted to a token-weighted mean. The token-weighted one is the pooled
  per-token figure, so the shift is a correction. It is exact only for llama.cpp
  (seconds over tokens); vLLM and SGLang derive the latency from a histogram
  whose count is inter-token intervals, not generated tokens, so there it is a
  close approximation.
- **The Latency panel's coverage note names every group** once the inter-token
  latency covers engines the others do not. Accepted: it says which figure
  covers which engines.
- **An engine at its baseline weighs nothing.** Its token total is 0 on the
  first scrape. Beside an engine that has generated tokens it carries zero
  weight, so it drops out of the figure while still counting in the coverage.
  When every engine is at its baseline, the combination falls back to a simple
  mean until tokens flow.
- **The earlier consequence now holds for the request-weighted latencies
  only.** An engine with no request count still cannot enter those, but it can
  enter the inter-token latency.

### Considered options

- **Keep the inter-token latency request-weighted.** Rejected because it leaves
  out the engine that only reports a per-token latency, and a request count
  says little about how many tokens the latency was averaged over.
- **Weight every latency by tokens.** Rejected because time to first token,
  end-to-end latency and queue time are per-request measures. Token weights
  would let long generations outvote short requests.
- **Make `total_requests` count from the baseline too.** Left out of #151. The
  request weight is not what broke.

## Amendment: TTFT's tail is a group of its own

Hibana (v0.3.0) reports time to first token as two quantiles, a p50 and a p95.
It computes them itself over a window of its most recent requests, up to 2048.
It keeps no histogram, so it has no p99, no buckets and no SLO goodput.
`TtftPercentiles` held all five, so Hibana had two choices, both wrong:
- declare the group, and its p99 and goodput would read `--`, "not yet", for
  figures that never come;
- not declare it, and the two figures it does report would be hidden.

**TTFT's percentiles split at the tail.** There are eighteen groups:
- `TtftPercentiles` is the p50 and the p95.
- `TtftTail` is the p99, the histogram buckets and the SLO goodput read off
  them: what a histogram over every request gives.

A percentiles object is therefore split by quantile: its `p99_ms` belongs to
`TtftTail`, its `p50_ms` and `p95_ms` to `TtftPercentiles`. The backend nulls
each quantile whose group the engine does not report, as it nulls any other
field.

Only TTFT is split. E2E, ITL and TPOT stay one percentiles group each, since no
engine reports part of them; splitting one of them later is the same change.

### Consequences

- **vLLM, SGLang and infernix report both groups**, so nothing they show
  changes. A coverage note counts `TtftTail` as `TtftPercentiles`, once,
  wherever it covers as many engines, so a host without an engine reporting
  only the p50 and p95 reads as before the split.
- **The Latency panel's TTFT tile** follows the latency mode per statistic:
  p50 and p95 read `TtftPercentiles`, p99 reads `TtftTail`, and the mean reads
  `TtftMean`, never a percentile. On Hibana the TTFT tile therefore reads "not
  reported" at the mean and at p99, and shows a figure at p50 and p95.
- **The SLO Goodput panel's TTFT tile belongs to `TtftTail`**, since goodput is
  read off the buckets. An engine that reports none of its groups but does
  report TTFT's p50 and p95 is said not to report SLO goodput rather than
  latency percentiles.
- **All models combines at the new grain.** The p50 and p95 combine over the
  engines that report `TtftPercentiles`, the p99 and goodput over those that
  report `TtftTail`; each quantile is masked by its own group. Beside vLLM, a
  Hibana engine therefore makes the Latency panel's coverage note name the
  groups separately.
- **Hibana's window is the engine's own.** Its p50 and p95 cover its most
  recent requests rather than the requests since the dashboard's warmup
  baseline. They are still TTFT quantiles, which is what the field names, and
  there is no baseline to subtract from a quantile.

### Considered options

- **Declare `TtftPercentiles` and leave the rest `null`.** Rejected: a `null`
  field of a reported group reads `--`, the "not yet" the tile grain was cut to
  avoid.
- **A group per quantile.** Rejected as finer than any engine needs: none
  reports a p50 without a p95, and it would have split every latency, not one.
- **Fill the p99 from the p95.** Rejected: a field holds only the quantity it
  names.

## Amendment: request slots and expert placement

Basalt (v0.7.2) reports two things no group held: how many requests it runs at
once, and, for a mixture-of-experts model, where the routed experts live. Each
is a group of its own, appended to the wire order, so there are twenty:
- `RequestSlots` is `request_slots`. It is not part of `ActiveRequests`: every
  engine that counts its running requests would then have to know its slots,
  and none of the others says.
- `ExpertPlacement` is `experts_total`, `experts_on_gpu`,
  `expert_gpu_cache_mib` and `expert_host_ram_mib`. The GPU expert cache and
  the host-RAM copy of the experts are two fields, never one. On a GB10 both
  come out of the one unified pool, and their sum is not a size the model has.

### Consequences

- **A group can follow the model.** Basalt declares `ExpertPlacement` only
  while the model it serves has routed experts, as a scrape of that model
  serving says; a dense model's Experts panel says "not reported". It is the
  llama.cpp router's rule applied to one group: what the engine declares
  follows what it is running.
- **vLLM no longer declares every group.** It reports every serving group,
  and neither of these.
- **Request slots are a line, not a panel.** The Requests panel's Active tile
  reads "of N slots" under the count. Expert placement has a panel of its own,
  Experts.
- **All models sums both groups, slots only against their own requests.**
  Experts and MiB add up across the engines that report them; the GPU cache
  and the host-RAM copy each sum apart. The active requests read against slots
  only when every engine counted in them reports its slots: a vLLM's requests
  do not run in a Basalt's slots, and "21 of 8 slots" would say they did.
- **Basalt's per-request prefill throughput is its own, not vLLM's formula.**
  vLLM's `per_request_prompt_tps` is prompt tokens over TTFT seconds. Basalt's
  is the prompt tokens it read, those from the prefix cache left out, over the
  seconds it spent reading them, three counters of one population
  (`basalt_prompt_tokens_total`, `basalt_prefix_cache_hit_tokens_total`,
  `basalt_prompt_seconds_total`). Its TTFT includes the queue, and its
  histograms miss the raw completions its token counters hold, so prompt
  tokens over TTFT would mix two populations and count queueing and cached
  prefixes as reading: on the captured instance 20.9k tok/s, against the
  7.3k it read at.

## Amendment: expert activity

Basalt also counts how often each routed expert is looked up, and sends the counts
as a map of up to 640 cells. `ExpertActivity` is that map, `expert_activity`, and
the twenty-first group. It is not part of `ExpertPlacement`: an engine can know
where its experts are and not count their use, and Basalt itself has no map before
its first report.

### Consequences

- **A cell means one of two things, and the field says which.** Basalt v0.7.2
  sends a sample of the experts, one to a cell. Later versions add neighbouring
  experts up. `cells` is `Sampled` or `Summed`, so a panel never calls the lookups
  of a sample the model's.
- **Each poll declares the group for itself.** Basalt has it while its stats hold a
  map that counts lookups. A dense model's map counts none, and a map that cannot
  be read is no map.
- **It has no history.** A map is about 5 KB, nearly as much as the rest of a
  snapshot. The feed keeps the newest snapshot's alone, for a client to open with.
- **All models has none.** Cell 40 of one model has nothing to do with cell 40 of
  another.

### Considered options

- **Fields for the layer and the expert of a cell.** Basalt does not send how many
  experts a layer has, so they would be a guess.
- **Leave the group declared and the map `null` for a dense model.** Rejected: the
  panel would then wait for a map that never comes.
