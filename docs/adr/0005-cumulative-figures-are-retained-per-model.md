# Cumulative figures are retained per model

**Status:** accepted (2026-12)

Every cumulative figure on the metrics contract was arithmetic on the counters
of one engine process, measured from a warmup baseline the dashboard held in
memory. The token totals, the latency means and percentiles, the goodput and
the average rates went back to zero when the engine restarted, and again when
the dashboard did. An operator who restarted the dashboard to upgrade it lost
figures that were still true.

**Each model has a retained total, and every cumulative figure is read off
it.** The retained total is the sum of what every engine process counted for
the model while the dashboard was folding it. Counters add. Histograms add
bucket by bucket. The running mean of a rate is kept as its sum and its count,
which add too. Gauges and the rates between two polls are not retained. They
are live readings and stay the engine's own.

**Retention is kept under engine type, endpoint and model name.** The same
model on two endpoints is two entries. Two models that take turns on one
endpoint are two entries, and a model that returns finds its total where it
left it.

**One rule folds a scrape, whichever side restarted.** An engine's session
with a model keeps a cursor, which is the engine's own reading at the last
fold. A scrape adds `reading − cursor` to the model's total and moves the
cursor. A counter or a histogram bucket below the cursor is an engine that
restarted. Nothing is folded on that scrape, the session warms up again, and
the total keeps what it had. The total and the cursor are stored together, so a dashboard that
restarts folds `reading − cursor` on its first scrape like any other. That
counts the requests served while the dashboard was down.

**Each engine snapshot says when its model's retention began**
(`retained_since`, epoch seconds), and an operator can reset one model, which
zeroes its total and moves that moment to now.

## How this squares with ADR-0004

[ADR-0004](./0004-engines-declare-what-they-report.md) says a field holds only
the quantity it names. It allows arithmetic on the engine's own counters and
rules out "a count of requests the dashboard happened to observe" standing in
for the engine's request count.

A retained figure is arithmetic on the engine's own counters. It is a sum of
differences of them, the arithmetic a rate already used, carried across more
than one engine process. An engine that lacks a counter has no retained figure
for it, and nothing the dashboard counts by itself enters one. The metric
groups an engine declares do not change.

What changes is the window a field covers.

- **`total_requests` is no longer the engine's lifetime count.** It is the
  requests the engine counted for this model since `retained_since`. This
  overturns the line of ADR-0004's #151 amendment that kept it a lifetime
  count, and takes the option that amendment left out. The request count now
  covers the window of the latencies it weights in **all models**, as the
  token totals have since #151.
- `preemptions_total` and the speculative-decoding totals, acceptance rate and
  mean acceptance length move the same way, from the engine's lifetime to the
  model's retention.
- The token totals, the prefix-cache totals and rate, and every mean,
  percentile, goodput figure and histogram counted from the warmup baseline of
  the running engine process. They count from `retained_since`.
- `avg_tokens_per_sec` and `avg_prompt_tokens_per_sec` are the model's
  retained running means.
- While an engine warms up, the totals show what the model has retained. They
  showed the engine's own counts.
- While an engine warms up, the means, percentiles and goodput show what the
  model has retained, unless it has retained nothing yet, being new on its
  endpoint or just reset. They were blank through every warmup. The rates
  between two polls stay blank through every warmup, since they would span
  the warmup requests. `warming_up` keeps its meaning: the engine is skipping
  its warmup requests.

Hibana's TTFT p50 and p95 and SGLang's acceptance gauges are the engine's own
figures over its own window. They stay live, as ADR-0004 left them.

## What is undercounted

A retained figure is a floor. Each case below loses counts the engine made,
and none invents one.

- **Before the dashboard first saw the model**, and the warmup requests of
  every engine start (`SPARK_WARMUP_SKIP_REQUESTS`). The second is on purpose.
- **Around an engine restart.** What the old process counted after the last
  scrape is gone with it, and the new process counts from the end of its
  warmup.
- **An engine restart while the dashboard is down.** What the old process
  counted after the last stored cursor is lost. If the new process has
  already counted past every counter and bucket of that cursor, the restart
  is not seen, and the first fold comes up short by the cursor.
- **A session still warming up when the dashboard stops** is not stored. The
  engine is warmed up again.
- **While the model's name is unknown, unless the same process names the same
  model again.** The session of the model last named on the endpoint is left
  as it was, so when its name comes back on the same process, the next fold
  counts every request served meanwhile. If the process restarted meanwhile,
  those requests are lost as around any restart. If another model's name
  comes back, they count toward no model. See below.
- **A histogram whose bucket bounds change**, as an engine upgrade can do,
  starts that distribution over. Its sum and count carry on.

One case can count toward the wrong model. An engine that restarts with
another model without failing three health probes in a row, and whose new
process is already past every counter and bucket of the old cursor at the
next scrape, is not seen to restart. Its requests count toward the old model until the
model name is refreshed, ten minutes at most. The old cursor has to be at or
near zero for that, so it takes an idle engine swapped within three polls.

## When there is no model name to key on

- **The name is unknown**, because the engine has not answered for it or
  refuses to. The engine accumulates under no name, in memory. Its panels
  fill as they did before. That accumulation is never stored and is dropped
  when a name arrives. It is not handed to the model, since nothing says the
  requests were that model's. The session of the model last named there is
  kept meanwhile, and counts the requests itself if that model's name comes
  back on the same process.
- **The cached name is stale.** An engine can restart with another model
  faster than the dashboard notices it was gone. Its counters fall, which
  drops the cached name. Nothing is folded on that scrape, and the name is
  asked for again before the next one.
- **The name was a guess.** A name read off the command line that differs
  from the one the engine later reports is another key.
- **The engine has no single model.** Ollama, and a llama.cpp router, report
  no metric group. Nothing is folded for them and `retained_since` is `null`.

## Where it is stored

Retention is one file, `<state-dir>/retention.json`, beside the dashboard
configuration. It holds each named model's total and each folding session's
cursor, under a format version.

- **It is written whole and atomically**, through the write the configuration
  uses ([ADR-0003](./0003-instance-scoped-last-write-wins-configuration.md)).
  A crash leaves the previous file or the new one.
- **It is written on a timer, every ten seconds when something changed, and
  when a model is reset.** Never at shutdown. A dashboard that is killed has
  lost at most one period, and the engines' own counters give that back to
  every session whose engine is still running at the next start.
- **Total and cursor are from one moment**, so a second run, or a run after a
  crash, folds each request once.
- **Nothing wrong with the file stops the dashboard.** A missing file starts
  retention empty. A corrupt file starts it empty and is replaced at the next
  write. A file of an unknown format version is left untouched and retention
  stays in memory for that run, so a rollback does not destroy what a newer
  build wrote. Each case logs a line.
- **In read-only mode** what the file holds is loaded and nothing is written.
  Retention carries on in memory.
- **`--demo` keeps retention in memory**, and the demo engines fold nothing.
- **Entries are not pruned.** A model or an endpoint that never returns keeps
  its entry. The key includes the endpoint, so an engine that moves to another
  address starts a new entry.
- **Two dashboards on one state directory** each write the whole file, and
  the last write wins, as for the configuration. Each folds from the cursor it
  loaded, so neither counts a request twice. A reset made on one is
  overwritten by the other.

The file is the backend's own format, which the frontend never reads. It is
not a second cross-language contract
([ADR-0002](./0002-configuration-is-an-opaque-document.md)).

## Resetting a model

`DELETE /api/retention?engine_type=…&endpoint=…&model=…` zeroes one model's
retention. The three parameters are the retention key, spelled as the engine
snapshot spells them. `model` is left out for an engine with no model name.

The reset keeps the session's cursor, so nothing the engine counted before it
comes back. It is idempotent in its answer and in the figures it leaves, which
are zero. A second reset moves `retained_since` to its own time, so the figures
count from the later one. A reset of a model nothing is retained for answers
`204` like any other. A read-only instance answers `503`, as it does
for a configuration write, because a reset it cannot store would be undone by
its next restart.

## Considered options

- **A baseline per session, and `prior + (reading − baseline)`.** Rejected
  because it stores three things that must agree, and a restart has to
  rebuild the baseline. A cursor and a total are two, and one rule.
- **Retain the derived figures.** Rejected because percentiles and means do
  not add. Counters and buckets do, and every figure is derived from them
  already.
- **Key by model name alone, or by endpoint alone.** The first merges two
  endpoints into one figure. The second hands a swapped-in model the previous
  model's data.
- **Keep `total_requests` a lifetime count beside the retained figures.**
  Rejected because it restarts with the engine, which is what retention is
  for, and it would leave one panel on two windows.
- **Attach what an unnamed engine counts to the last model named there.**
  Rejected because it can count a new model into the old one's total.
- **Read the average rates off the retained token totals.** Rejected because
  the average is defined as the mean of the nonzero rates, which holds steady
  while an engine idles. Tokens over wall time is another figure.
- **Store at shutdown.** Rejected because a kill or a power cut skips it.
- **Reset in memory on a read-only instance.** Rejected because the stored
  totals would come back at the next restart.
- **A time-series store.** Out of proportion for totals that add, and an
  unbounded database is the kind of capability this project gates behind an
  opt-in flag.

## Consequences

- **This is a metrics-contract change.** `EngineSnapshot.retained_since` is
  new, and the fields listed above cover a new window under their old names.
- **An engine restart no longer empties a panel.** The engine reads as
  warming up and its rates between two polls are blank until warmup ends. Its
  latencies, goodput and average rates show what the model retained, and its
  totals stand still meanwhile.
- **A figure is as old as `retained_since`.** A latency mean over a month
  moves slowly. The reset is the remedy, per model.
- **All models** combines retained figures, so its weights no longer drop to
  zero when one engine restarts.
