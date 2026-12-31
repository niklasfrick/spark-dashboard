# Spark Dashboard

A live observability tool for a DGX Spark host: what the hardware and the
inference engines on it are doing right now. A Rust backend collects metrics and
serves an embedded React frontend; the frontend renders them as an arrangement
of panels the operator owns and the server stores.

This is a **single context**. The backend and the frontend share one domain and
one wire format, so there is one glossary for both. Architecture decisions live
in [`docs/adr/`](./docs/adr/).

## Language

### Who and what

**Operator**:
The person running the dashboard on their own machine. There are no accounts,
roles or per-user state — every operator on an instance sees the same thing.
Whoever reaches the private port is one. Whoever is meant to look and not to
touch is a **visitor**.
_Avoid_: user, admin, viewer (the public page in the code, and no person)

**Visitor**:
Someone who looks at the **public dashboard** on its own port. A visitor changes
nothing there and is told what a panel shows, never how to set something up or
put it right. Their own browser keeps the theme, the engine rotation, the latency
statistic and the SLO objectives, as it does for an operator.
_Avoid_: guest, viewer, user, public user

**Engine**:
An inference server on the host, detected by process scan or the Docker API and
polled for metrics over its own API. Identified to the backend by its
**endpoint**; identified in the UI by **engine type** and endpoint together,
since a host can run several of the same type. An engine serves one model, or —
for an engine type that loads on demand — several that come and go; it is one
engine either way.
_Avoid_: server, model, backend (the backend is the Rust process)

**Engine alias**:
What stands for an engine's endpoint on the **public dashboard**:
`engine-9c136dfa`, made from the endpoint and the same in every release. A pin
in the public document holds it. The interface leaves it out unless another
engine has the same engine type and the same model, and is then told apart by
it. It keeps the endpoint off the page and out of the feed, and does not keep it
secret: someone who wants to can work out a LAN address and its port from it.
_Avoid_: engine id, public endpoint, anonymized endpoint

**Engine type**:
Which inference server software an engine is (vLLM, SGLang, llama.cpp, infernix, Hibana,
Basalt, TensorRT-LLM, TensorFold, DGPP, Ollama).
Decides how the engine is detected and which metrics it can report.
_Avoid_: engine kind, runtime, flavor, provider (a provider publishes models)

**Loaded model**:
A model an engine of an on-demand engine type (Ollama) holds in memory right
now, as that engine reports it: name, parameter size, quantization, size. The
engine carries the list of them in place of the single model other engine types
have; the list may be empty, which is an engine that is running and idle, not
one that is stopped. Models loading and unloading never change the engine's
identity.
_Avoid_: running model, active model, installed model (installed is not loaded)

**Metric group**:
A set of engine metrics an engine reports together or not at all. The groups
are cut where the panels cut **series**, so that each is all-or-nothing on every
engine type: throughput, batch size, active requests, request total,
preemptions, queue time, KV cache, prefix cache, speculative decoding, each
latency (TTFT, E2E, ITL, TPOT) as a mean and as percentiles, TTFT's tail —
its p99, histogram buckets and SLO goodput — apart from its p50 and p95, request
slots, expert placement and expert activity. An engine
**reports** a group or does not, and says which on the metrics contract. A panel
none of whose groups is reported says so and keeps its grid slot; a series whose
group is not reported keeps its place in the panel and reads "not reported".
Neither shows a zero or a dash. See
[ADR-0004](./docs/adr/0004-engines-declare-what-they-report.md).
_Avoid_: capability, feature, supported metric

**Request slots**:
How many requests an engine runs at once at most; **active requests** fill
them. A metric group of its own. Where an engine reports it, the Requests panel
says "of N slots" with the active count in the forms that have room for words: a
figure and a table.
_Avoid_: batch size (tokens per engine step), concurrency limit, capacity

**Expert placement**:
Where a mixture-of-experts model keeps its routed experts: how many of them its
GPU expert cache holds, the GPU memory that cache takes, and the host RAM their
copy takes. The cache and the copy are separate allocations, shown side by side
and never summed — on a unified-memory host they come out of the same pool. A
metric group declared only while the served model has routed experts.
_Avoid_: expert offload, VRAM experts, expert memory (as one sum)

**Expert activity**:
How often a mixture-of-experts model looks its routed experts up now, as a map of
cells in the engine's own order. A cell is one expert of a sample, or a run of
neighbouring experts added up, and the map says which. A metric group of its own,
declared while the engine sends such a map. It has no history, and the maps of two
models are never combined. It says how much the experts are used, and **expert
placement** says where they are.
_Avoid_: expert heat, expert load, expert utilization (an expert has no full scale)

**Metrics off**:
A running engine whose engine type can report metrics but whose metrics endpoint
is disabled by how it was launched. Distinct from a metric group that is not
reported: the remedy is a launch flag, and the panel names it.
_Avoid_: metrics disabled, unavailable, unsupported

**Metrics refused**:
A running engine whose metrics endpoint is enabled but answers 401/403 because
the dashboard has no key it accepts (`metrics_error: AuthRequired` on the
metrics contract). Sibling of **metrics off**, with a different remedy: the
operator supplies the provider API key rather than a launch flag, and the panel
says authentication is required. Never latches as metrics off, and ends with the
engine no longer running.
_Avoid_: metrics locked, unauthorized, auth error

**Provider**:
The Hugging Face organization (or user) that made the model, whose Hugging Face
avatar is the mark beside it: Qwen for a quantized copy of Qwen3-8B, whoever
quantized it. While it is not known which model an engine serves, the provider
is the owner of the repo its launch loaded, and a model with neither has none.
Not a synonym for engine — one engine serves models from many providers, though
the older `SPARK_DASHBOARD_PROVIDER_API_KEY` flag uses the word that way.
_Avoid_: vendor, org, publisher

**Official name**:
The name a model is published under on Hugging Face, without its provider and
spelled as its provider spells it (`Qwen4-35B-A3B`). Found from what the engine
loaded and the name it serves, by equality and never by likeness
([ADR-0008](docs/adr/0008-a-model-is-identified-by-name.md)). A model that
equals none has no official name.
_Avoid_: display name, pretty name

**Served name**:
The id an engine's own API lists its model under (`qwen4-35b-a3b`), which is
what a client asks for. The operator can set it to anything, so it is always
shown beside the official name.
_Avoid_: alias (an **engine alias** stands for an address), slug

**GPU index**:
The integer NVML reports for a device, and the identity a panel pins to. GPUs
have no other stable key.
_Avoid_: device id, GPU name

**Retention**:
What a model has counted across every engine process that served it and every
run of the dashboard that watched it. The engine's counters and histograms are
added up per model, under engine type, endpoint and model name together, so the
same model on two endpoints is retained twice and a model that returns to an
endpoint finds its figures there. An engine whose model has no name yet
accumulates under none, in memory only. See
[ADR-0005](./docs/adr/0005-cumulative-figures-are-retained-per-model.md).
_Avoid_: history (the charts' rolling window), lifetime totals, statistics

**Retained figure**:
An engine metric read off the model's retention: a total, or a mean,
percentile, goodput figure or average rate derived from one. It survives an
engine restart, showing while the new engine warms up, and a dashboard
restart. `total_requests` is one, so it is the
requests counted for the model since **retained since**, not the engine's
lifetime count. It never takes a **state**. Its opposite is a **live figure**, which is a gauge or a rate
between two polls and is the engine's own reading.
_Avoid_: cumulative metric, lifetime counter, persistent metric

**Retained since**:
The moment a model's retention began: when the dashboard first saw the model
on its endpoint, or when an operator last reset it. Every retained figure of
the engine counts from it. On the metrics contract as `retained_since`, `null`
for an engine that reports no metrics.
_Avoid_: uptime, start time, since boot

**Retention reset**:
Zeroing one model's retention so that its retained figures start over from
now. It touches one model on one endpoint and nothing else. Doing it again
zeroes the same figures and starts them over from the later moment.
_Avoid_: clear stats, reset counters (the engine's own counters are untouched)

**Metrics contract**:
The JSON snapshot shape the backend broadcasts over the WebSocket and the
frontend types mirror. It is the project's **only** cross-language contract —
see [ADR-0002](./docs/adr/0002-configuration-is-an-opaque-document.md). The
**public dashboard** gets the same shape with other contents: an **engine alias**
for an endpoint, and no model paths.
_Avoid_: API schema, protocol

### The dashboard an operator arranges

**Panel**:
One metric in one rectangle on the grid — the unit an operator moves, resizes,
retitles, adds and removes. Panels are fine-grained on purpose: one per metric,
not a handful of fixed composite cards.
_Avoid_: card, widget, tile

**Panel type**:
Which panel a panel is (`gpu-temperature`, `engine-latency`, `logs`, …). The ids
are persisted verbatim in the configuration, so renaming one is a migration
rather than a refactor. `frontend/src/lib/dashboard/panels.ts` is the list. Most types
are numeric and are drawn from their **series**. Six are not (Engine, All
engines, GPU events, Expert activity, Inference requests, Logs): each draws itself
and offers no **form**.
_Avoid_: panel kind, panel variant

**Series**:
One quantity a panel type shows, such as TTFT on the Latency panel. A series has
a label, a unit and a current value, and where it exists a full scale, **limits**
and a history. Each type's series are declared once, in
`frontend/src/lib/dashboard/descriptions.ts`, and every form draws from that
declaration. The operator picks which ones a panel shows, stored as the panel's
`series`. Until then it shows all of them, except where some are parts of
another: memory in use is shown alone, unless the form is a stack or a table.
CPU cores have no series to pick, because the cores differ from host to host.
_Avoid_: metric (a field on the metrics contract), dataset, tile

**Form**:
How a panel draws its series: figure, gauge, level, line, area, columns, stacked,
heatmap, cells or table. The interface calls it the **chart type**. Each panel
has one, stored as its `form`. A panel type **offers** only the forms that its
data can fill, so there is no gauge without a full scale and no line without a
history. A stored form that the type does not offer reads as **automatic**. In a
box too small for the form, the panel draws a denser one of the same values, the
settings say so, and the chosen form comes back when the box grows. See
[ADR-0006](./docs/adr/0006-panels-are-drawn-from-a-description.md).
_Avoid_: chart type (in code, since a figure and a table are not charts), view,
visualization, mode

**Automatic** (of a form):
The form of a panel whose operator chose none: the one recommended for the panel
type, `auto` in its description. The settings call it **Auto**. Every panel
starts with it, and it gives way in a small box by the same rules as a chosen
form. A **page source** can be automatic too, which is a different default.
_Avoid_: default form, responsive mode

**Token total**:
A series that counts tokens since **retained since**: Processed, Generated, Prefix
queries, Accepted and Drafted. A panel writes it in full, `4,598,242`, wherever it
can hold that, and short, `4.6M`, elsewhere. The operator can have a panel's totals
always short, stored as the panel's `shortenTotals`. What fits follows from the box
and the longest total, never from what it reads now.
_Avoid_: token count (of what?), counter, compact mode

**Limit**:
A value of a series that is too high, `warning` or `critical`, such as 70 and
85 °C for the GPU temperature. Limits are built in, not configured. A series
without limits is never judged. SLO goodput has **targets** instead, which are
marks on its scale and never start a state.
_Avoid_: threshold (the operator's SLO thresholds are objectives for goodput)

**State**:
Whether a series is outside its limits now: warning, critical, or neither. It
starts after two seconds at or above a limit, and ends with the first sample
below it or at a gap in the data. A series without a history takes its state at
once. A state and a lost connection are the only things that fill a plate or a
header, with an icon and words, and amber and red are kept for them. Only a
**live figure** takes a state: a retained figure tells of weeks and not of now.
_Avoid_: status (an engine's: running, loading, stopped, error), health, severity

**Alarm**:
The header's entry for a panel on this page with a state: its worst value, worst
panels first. Choosing one goes to its panel. A value that several panels show is
listed once. An alarm is what the page says while someone looks at it. It is not
a notification, it is not kept, and nobody acknowledges it.
_Avoid_: alert, notification, incident

**Theme**:
Day or Night. Every **color preset** has both. A browser follows its system until the
operator picks one in the header, and then keeps the choice in browser storage,
like **engine rotation**. It is never in the **dashboard configuration**.
_Avoid_: dark mode, light mode, color scheme, preset (a preset has both themes)

**Color preset**:
A named set of colors for the whole dashboard: a **ground**, an **accent** and eight
**series colors**, each for Day and for Night. The operator picks one, and may put a
color of their own in place of any part. It is part of the dashboard configuration,
so every screen shows the same. The values are in
`frontend/src/lib/color/presets.json`. Not the **preset**, which is a page.
_Avoid_: theme, palette (the list of panel types), skin

**Series color**:
The color a **series** is drawn in: one of the eight **slots** of the color preset by
number, or any color the operator picked. The most specific of three levels wins: the
panel's own, then that of the series everywhere, then the slot its description
names. It is stored as picked, and darkened by day or lightened by night when it is
drawn, as far as it takes to be readable. See
[ADR-0007](./docs/adr/0007-color-belongs-to-the-series.md).
_Avoid_: panel color, GPU color, engine color, rank

**Ground**:
What everything else is drawn on: the page, the panels, their plots and the bands in
them, one hue in steps of lightness. The operator's own ground gives the hue. The
lightness stays, so that text reads as well on any. The operator reads "Background".
_Avoid_: background (of what?), surface

**Accent**:
The color of what the operator can press or has chosen: the primary button, the
chosen option, the selected text. Never of a value.
_Avoid_: primary color, brand color, highlight

**Page**:
One named arrangement of panels, with its own stable id and URL. Pages are how
one dashboard holds a training view and an idle health view side by side. Header
**tabs** switch between them; a tab is the control, not the thing.
Pages are kept in an order the operator sets from page config.
The root URL pins no page: it returns to the page this browser last viewed, or
the first page when that one is gone. A page's own URL always wins.
_Avoid_: tab, view, screen, dashboard (singular)

**Geometry**:
A panel's placement in grid cells — `x`, `y`, `w`, `h` on a 12-column grid with a
hard row cap. Row height is derived from the measured container at render time
and is never persisted.
_Avoid_: position, layout (a layout is the whole page's arrangement), size

**Binding**:
What a panel points at: a GPU by index, an engine by endpoint, or the sentinel
**`follow`**. A binding whose target is absent renders a placeholder keeping its
grid slot; silent substitution is prohibited.
_Avoid_: data source, target (a target is what a binding resolves *to*), filter

**Follow**:
The default binding, and the sentinel every panel in the preset and in every
starting layout carries. It resolves to the **page selection**, which is what
makes one static preset correct on a one-GPU laptop and on a four-GPU server.
_Avoid_: auto, inherit, default binding

**Page selection**:
The GPU and engine target a page's `follow` panels resolve against. Three layers,
strongest first: what was chosen this session — by the operator, or by **engine
rotation** — (stored sparsely, so an absent key means "never chose" rather than
"chose nothing"), the page's **page source**, then the host's defaults.
_Avoid_: current GPU, active engine, global filter

**Page source**:
The persisted per-page default for what following engine panels show: one engine
by endpoint, or **all models** — the aggregate. Absent means automatic — the **host
default**: the first running engine that reports metrics, otherwise the first
running engine, otherwise the first detected — which is what every page starts
as and what the preset ships with.
Chosen from the **page config** control beside "Edit layout" and written the
moment it is chosen, like a rename — not part of an edit session.
_Avoid_: page filter, default engine (it may also be the aggregate), page binding

**All models**:
The combined view across every running engine: throughput and counters sum,
latencies are weighted means (`lib/engineAggregate`), each weighted by what it is
measured per: requests for time to first token, end-to-end latency, time per
output token and queue time; generated tokens for the inter-token latency. A
following panel rendering it says so — a combined figure wearing no name would
read as one engine's. It spans engines, however many models each holds, and
combines only the engines that report the metric — saying so when that is not
all of them. An engine whose metrics are off is left out the same way, a
request-weighted latency leaves out an engine that reports no request count,
and the token-weighted one an engine that reports no throughput. When no running
engine reports a figure's group the panel says so, never a zero; the history
charted for all models follows the same rule.
Per-engine things (logs, engine identity, a pin) never aggregate.
_Avoid_: global view, all engines (the panel type "All engines" is the overview
panel; the page source is about what following panels render)

**Engine rotation**:
A browser's setting — off, or 3, 5, 10 or 20 s — that steps a page's following
engine panels through **all models** and then each running engine in snapshot
order, for a wall display nobody is standing at. It writes the page selection's
session layer, so it overrides the **page source** for that browser only and
hands the page back to it when it stops; pinned, GPU and host panels never move.
Meanwhile the header's alarms check a following panel against every running
engine and name the engine, whichever one the page is at.
Off by default, idle with fewer than two engines running, and frozen in **edit
mode**. Kept in browser storage like the latency statistic and never in the
**dashboard configuration**: one screen cycling must not set every screen
cycling.
_Avoid_: auto-rotate, carousel, tab rotation (the pre-0.14 feature it replaces
cycled in-page engine tabs), page rotation (cycling between pages is a different
thing, and not built)

**Time window**:
How much history a panel covers (`5m`, `10m`, `15m`). Per panel, not per page: a
spike and a trend belong on the same page. It is the time axis of a chart, and
the span of the low, peak and average in a figure or a table. The settings hide
it for a form that shows current values only, and the panel keeps the stored one.
_Avoid_: range, timespan, zoom

**Edit mode**:
The explicit mode in which panels can be dragged, resized, added and removed,
ended by **Save layout** or **Discard**. Outside it panels are fully interactive
and never move; inside it live motion freezes. It works on the **stacked
column** too, short of resizing. There a drag changes the **phone order**.
_Avoid_: design mode, unlocked, edit state

**Stacked column**:
What a page becomes when it is 640 px wide or less, as on a phone: every panel full
width, one under the other, scrolling. The panels stand in the page's **phone
order**, or in desktop reading order while it has none. Everything else about the
column is derived and never stored, and widening restores the authored
arrangement exactly. An edit session there edits that authored arrangement:
adding (first free slot, as anywhere), removing with Undo, a panel's settings,
Save and Discard all work, and a session survives crossing the width either
way. Moving a panel changes the phone order and no cell. Resizing waits for a
wider screen, as every panel of the column is full width. A panel added there
takes its turn in the column and is scrolled into view.
_Avoid_: mobile layout, phone layout (there is no second layout), narrow mode

**Phone order**:
The order an operator gave a page's panels in the **stacked column**, stored with
the page as a list of panel ids. It holds no cells and no desktop shows it. A page
has one only once a panel was moved on a phone, and moving the panels back into
reading order removes it. A panel the list does not name, such as one added on a
desktop since, comes right after the panel it follows in reading order. See
[ADR-0009](./docs/adr/0009-a-phone-has-its-own-order.md).
_Avoid_: mobile layout, phone layout, sort order

**Palette**:
The list of every panel type an operator can add, opened in edit mode, under
three headings in this order: GPU, Host, Engine. Each panel type declares its
heading in `panels.ts`. Click-to-add places the panel in the first free slot, in
reading order.
_Avoid_: panel picker, library, add menu

**Out of room**:
The state of a page that cannot take a drop, a resize or a new panel without
breaking the row cap. It is an outcome the operator is shown, never a silent
no-op.
_Avoid_: full, overflow, no space

**Preset**:
The one-page arrangement rendered when nothing is stored — a static document, not
one generated from the host it lands on. "Fresh install" and "reset" are the same
state: the document does not exist. The colors have presets of their own, the
**color presets**.
_Avoid_: default layout, template, seed, factory settings

**Starting layout**:
A built-in arrangement a new page can start from, offered by **New page** (the
"+" after the last tab) ahead of an empty page, and chosen there by default. Its panels are copied into the page when it is made; from then on
the page is the operator's like any other, and nothing ties it back to the
layout. **Standard** — the pre-0.14 fixed dashboard's reading order, every panel
following — is the only one; pages made while it was called Legacy keep that
name. It is not the preset: the preset is the one document
rendered when nothing is stored, while a starting layout renders only when asked
for, only ever adds a page, and never changes what a fresh install opens on.
_Avoid_: template, seed, preset (the preset is what renders when nothing is
stored), default layout

### The dashboard visitors see

**Public dashboard**:
A second dashboard of the instance, for **visitors**, on a port of its own. There
is one only while `--public-port` is set. That port serves this dashboard, its
metrics and nothing else, and nothing on it writes. The operator edits it from the
private dashboard, under `/public`, where a banner names it. Its metrics are those
of every GPU and engine on the host, whichever panels it shows. See
[ADR-0010](./docs/adr/0010-the-public-dashboard-has-its-own-port.md).
_Avoid_: public page (it has pages), read-only dashboard (**read-only mode** is
something else), guest view, kiosk

**Private dashboard**:
The operator's own dashboard, where it has to be told from the public one. It is
private by the port being kept from strangers. It has no login.
_Avoid_: admin dashboard, internal dashboard, main dashboard

### What is stored, and where

**Dashboard configuration**:
The instance-scoped, versioned JSON document holding every page and every panel of
a dashboard. Shared by everyone who opens that dashboard, last write wins. An
instance has one, and a second one for its **public dashboard**, under the same
rules. `document` is the accepted short form in frontend code
(`DashboardDocument`).
_Avoid_: settings, preferences, layout file, per-user config

**Schema version**:
The integer at the head of the configuration, present since the first release.
It goes up with every change to what the document can hold, additive ones
included: a field, the name of a chart type, a series id, a color preset. An
older build then leaves the document alone rather than dropping what it does not know and saving
the loss. Two things need no new version. A new panel type: a build holds a type
it does not know as it was. The **phone order**: an older build ignores it and drops
it on a save, which loses that order and nothing else
([ADR-0009](./docs/adr/0009-a-phone-has-its-own-order.md)).
Migrations run in memory on load; there is no down-migration
([ADR-0003](./docs/adr/0003-instance-scoped-last-write-wins-configuration.md)
covers why neither is written back).
_Avoid_: config version, revision

**Retention file**:
`retention.json` in the state directory: every named model's retention, and for
each engine the reading its retention was last brought up to, which is what
lets a restarted dashboard count the requests served while it was down. The
backend's own versioned format, written on a timer and never read by the
frontend.
_Avoid_: stats file, metrics database, cache

**State directory**:
The one writable directory the server owns, holding `dashboards.json`,
`public-dashboard.json` and `retention.json`. Defaults
to `/var/lib/spark-dashboard` — a systemd `StateDirectory=` grant, a Docker named
volume — and moves with `--state-dir` / `SPARK_DASHBOARD_STATE_DIR`.
_Avoid_: data directory, config directory, storage path

**Read-only mode**:
What the dashboard runs in when the state directory was not writable at startup:
reads work, writes are refused with `503`, every `/api/dashboard` and
`/api/public-dashboard` response carries `x-spark-dashboard-read-only: true`, and a
banner says so. It is about the operator. The **public dashboard** is view-only for
a visitor whether or not the state directory can be written. Falling back
to browser-local storage is prohibited. Retention is loaded from the retention
file and kept in memory from there, and a retention reset is refused like any
other write.
_Avoid_: degraded mode, offline mode

## Out of scope

Recorded so it is not re-argued. Each of these was considered during the
dashboard rework (#68, spec #70), or since, and deliberately left out.

- **Import and export of the configuration.** Sharing the document would turn
  its schema into a public contract and multiply the migration burden for a thin
  use case on a single-instance tool. The file's location is documented instead
  (`docs/configuration-api.md`, `deploy/docker/docker.md`): copying it is the backup story.
- **Accounts or a password on the public dashboard.** It is there to be seen by
  anyone, and the project has no identity system to hang them on. A reverse proxy
  can ask for one. See
  [ADR-0010](./docs/adr/0010-the-public-dashboard-has-its-own-port.md).
- **More than one public dashboard.** It can have any number of pages, and each has
  its own URL. A second one would need a port, a document and an editor of its own.
- **Per-user layouts.** They require an identity system this project
  deliberately does not have. See
  [ADR-0003](./docs/adr/0003-instance-scoped-last-write-wins-configuration.md).
- **Conflict resolution between concurrent editors.** Last write wins is the
  documented semantic; there is no locking and no "someone else changed this"
  affordance. Same ADR.
- **Server-side understanding of the configuration.** No validation, no typed
  schema, no rendering — the server stores opaque bytes and enforces a size cap.
  See [ADR-0002](./docs/adr/0002-configuration-is-an-opaque-document.md).
- **Undo and redo inside edit mode.** Discarding the edit session is the
  substitute; undo over a grid with collision-driven reflow is disproportionately
  deep for the benefit. The one exception is removing a panel: the edit bar
  offers a one-step Undo that puts the last removed panel back with its id,
  title, source, window, form, series and other settings, on its own cells when
  they are still free. The next removal, Save and Discard each clear it.
- **Hand-authored mobile layouts.** The narrow-viewport layout is *derived*:
  panels collapse to a single column of full width, and widening restores the
  authored layout exactly rather than a recompacted approximation. An operator
  can change one thing about it, the **phone order**. A panel's size, its
  settings and whether it is on the page are the same on every screen. See
  [ADR-0009](./docs/adr/0009-a-phone-has-its-own-order.md).
- **A panel-count limit separate from the row cap.** A page that cannot fit
  another cell cannot fit another panel; one cap, one explanation.
- **Alerting, per-panel limits, and cost accounting.** An **alarm** in the header
  is not alerting: nothing leaves the page. See `.out-of-scope/cost-analysis.md`
  for the last of those.
- **A free choice of metrics in one panel, a second y-axis, a y-scale option and a
  latency statistic per panel.** See
  [ADR-0006](./docs/adr/0006-panels-are-drawn-from-a-description.md).
- **Flip-card chart interactions.** A glanceability decision, not a sequencing
  one — see `.out-of-scope/flip-card-charts.md`, which also records that layout
  contributions are no longer turned away now that arrangement is configuration.
- **Subpath deployment behind a reverse proxy.** Broken independently of the
  rework (assets are absolute-rooted); not regressed by it and not fixed by it.
