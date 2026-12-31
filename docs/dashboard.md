# Dashboard

Every metric is a panel that you place, and a page is whatever set of panels you put on
it. The arrangement is saved on the server and shared by everyone who opens the
instance. It outlives restarts, upgrades and container replacement.

- [What it measures](#what-it-measures)
- [Panels](#panels)
- [Editing a layout](#editing-a-layout)
- [Pages and kiosk URLs](#pages-and-kiosk-urls)
- [Choosing what a page shows](#choosing-what-a-page-shows)
- [Rotating between engines](#rotating-between-engines)
- [Choosing how a panel is drawn](#choosing-how-a-panel-is-drawn)
- [Limits and alarms](#limits-and-alarms)
- [Choosing colors](#choosing-colors)
- [Model names and logos](#model-names-and-logos)

## What it measures

**Hardware**, sampled every 500 ms by default through NVML, sysinfo and procfs:

- GPU utilization, temperature, power draw, clock frequencies, fan speed and PCIe
  throughput
- GPU events: thermal throttling, hardware slowdown and power brake
- CPU utilization, in total and per core
- Memory. CPU RAM and GPU VRAM are separate on discrete-GPU hosts, and one unified pool
  on systems where CPU and GPU share memory, such as DGX Spark GB10 and GH200
- Swap usage, and memory pressure: the share of the last ten seconds in which a task
  waited for memory. Memory pressure needs a Linux kernel that reports it in
  `/proc/pressure/memory`
- Disk and network I/O throughput

**Engines**, polled at the same interval. What you get depends on [what the engine
reports](./engines/README.md):

- Tokens per second, for generation and prompt
- Time to first token, inter-token latency, time per output token, end-to-end latency
  and queue time
- SLO goodput
- Active and queued requests, batch size, and request slots in use
- KV cache utilization and prefix cache hit rate
- Speculative decoding
- Where a mixture-of-experts model keeps its experts (GPU cache, host RAM), and a map of
  them that lights up as they are used

**History.** The server keeps 15 minutes, so a page opens with its charts filled. Charts
scroll between samples, and pointing at one marks the same moment on every chart of the
page. Token and request totals, averages, latencies and goodput are [kept per
model](./retention.md) across engine and dashboard restarts.

**Connection.** The dashboard reconnects on its own. The header says when the connection
is lost or no new values arrive, and which moment the values on screen are from.

## Panels

The palette offers every panel:

| Group | Binds to | Panels |
| --- | --- | --- |
| Per-GPU hardware | One GPU, by NVML index | GPU utilization, GPU temperature, GPU power, GPU clock, GPU memory, GPU fan, GPU PCIe, GPU events |
| Host-wide hardware | Nothing | CPU utilization, CPU cores, Memory, Disk I/O, Network |
| Engines | One engine, by endpoint | Engine, Prefill throughput, Decode throughput, Latency, SLO goodput, Requests, Cache, Speculative decoding, Experts, Expert activity, Inference requests, Logs |
| Engines | Nothing, it shows every engine at once | All engines |

The **Engine** panel shows each model's provider logo from Hugging Face, its official
name and, under *Model ID*, the id that a request to the engine has to name. Beside them
are the status, provider, engine, device and what is known of the weights. The engine's
own icon stands in for a logo that is unknown or fails to load. See [Model names and
logos](#model-names-and-logos).

The **Logs** panel needs the [log viewer](./log-viewer.md), which is off by default.

With several engines on a host, each panel names the one it is showing and marks the
provider of the model it is serving.

## Editing a layout

Choose *Edit layout* to drag, resize, add and remove panels. Live motion freezes while
you work. *Save layout* or *Discard* ends the session. Outside a session panels are
fully interactive and never move.

- **Add a panel.** Click a type in the palette, and it lands in the first free slot.
- **Remove a panel.** Use the bin on its frame, or *Remove panel* in its settings on a
  narrow panel. *Undo* in the edit bar puts the last one removed back.
- **Change a panel.** Its settings choose which series it shows, their colors, whether
  its token totals are shortened, and its time window (5, 10 or 15 min). You can also
  retitle it, or pin it to a specific GPU or engine instead of following the page.

**On a desktop** a page fits the viewport with no scrolling. **On a phone** it is one
column, in the reading order of your desktop arrangement. To change that order, hold a
panel's header and drag it up or down the column, or press its arrows. The phone keeps
the order for itself and your desktop layout stays as it is. Resizing waits for a wider
screen.

These choices belong to your browser and change nothing for anyone else:

- **Day and Night themes.** The dashboard follows your system until you pick one in the
  header.
- **Latency statistic.** Choose average, p50, p95 or p99 in a latency panel. One choice
  holds for every panel.
- **SLO targets**, which SLO goodput is measured against. They are kept per engine and
  model.
- **[Engine rotation](#rotating-between-engines).**

## Pages and kiosk URLs

A configuration holds any number of named **pages**. Each is a separate arrangement of
panels, such as a training view and an idle health view kept side by side.

You switch between pages with the tabs in the header, and add one with the **+** after
the last tab. Tabs that do not fit the header move into an overflow menu. On a screen
640 px wide or less the header is only a menu button, the page's name, the status dot
and the time. The pages, **Add page** and the page's own controls are in the menu. The
alarms or a lost connection stand below the header. While you edit a layout, the header
is the edit bar.

You rename, move and delete the page in view from its **Page config**, beside *Edit
layout*. **Move left** and **Move right** swap it with the tab beside it and store the
new order at once. The page keeps its URL.

### Adding a page

The **+** opens **New page**: a name, and what the page starts from. That is the
**Standard layout**, chosen already, or an empty page to fill from the palette. Enter
alone makes a Standard page and opens it. An empty page says that it has no panels and
offers **Add panels**, which starts an edit session with the palette open.

A name typed here also becomes the page's URL id, so `/pages/training` stays readable
for good. A page named later keeps the id it was born with.

The Standard layout is the fixed dashboard from before 0.14, in its reading order:

1. The engine's identity across the top
2. Prefill and decode throughput, latency, SLO goodput, requests, and cache with
   speculative decoding beneath it
3. The GPU row: utilization, temperature, power, clock
4. The host row: CPU, CPU cores, memory, disk I/O, network

Every panel in it follows the page. It has no log panel, because the log viewer is off
by default, so place one yourself if you turned it on. Unless you name it, the page is
called *Standard*, or *Standard 2*, *Standard 3* and so on if that name or its URL id is
taken. From then on it is a page like any other, to rearrange, rename or delete. Nothing
else changes: existing pages stay as they are, and a fresh install still opens on the
default preset.

### Page URLs

Each page has its own URL, built from a stable id and a readable slug:

```
/pages/<id>            e.g. /pages/overview
/pages/<id>/<slug>     e.g. /pages/overview/wall-display
```

The id is fixed when the page is created and never changes again. The slug is whatever
the page is called now, and is left out when it would only repeat the id. The second
example is the page created as *Overview* and since renamed to *Wall Display*.

**Only the id is matched.** Renaming a page rewrites the slug and leaves the id alone,
so a kiosk browser or a bookmark at the old URL still lands on the same page. Point a
wall display at one page's URL, and it comes back to that page after a reboot with no
interaction.

The root URL `/` pins no page. It opens on the page this browser last viewed, remembered
in the browser's local storage. Without one, or if that page has since been deleted, it
opens on the first page. Moving a page to the front is how you choose what a new browser
opens on. The address bar stays at `/`. A `/pages/` URL always wins over the remembered
page, so a kiosk pointed at one shows that page whatever else the browser opened.

### Resetting

Both ways to reset ask for confirmation in place first:

- **Deleting a page** from its Page config takes that page only. The last page cannot be
  deleted, because the dashboard always keeps at least one.
- **Reset dashboard**, at the bottom of the same Page config, removes the stored
  document and leaves the dashboard on its default preset. It is the same as
  [`DELETE /api/dashboard`](./configuration-api.md#http-api).

## Choosing what a page shows

A new panel does not carry an engine of its own. It **follows** the page, and the page
says what it follows. One saved arrangement therefore works on a laptop that runs a
single engine and on a server that runs four.

Make that choice in **Page config**, beside *Edit layout* in the header:

| Choice | What following panels show |
| --- | --- |
| **Automatic** | Whatever the host is serving: the first running engine that reports metrics, otherwise the first running engine. Every page starts as this, and the default preset uses it |
| **One model** | That engine, named by its endpoint, for as long as the page exists. A *Qwen page* opens on Qwen for every colleague and every kiosk |
| **All models** | Every engine at once, combined |

**All models** sums throughput and counters. Latencies are weighted means, by requests
or, for the inter-token latency, by generated tokens. An engine that counts no requests
(llama.cpp) therefore still enters the inter-token latency. A panel that shows the
combination says so, because a combined figure under one engine's name would misread.

- **It is not part of an edit session.** What a page shows is stored the moment you
  choose it. You need no *Save layout*, and no session.
- **It does not bind pinned panels.** A panel pinned to an engine goes on showing that
  engine whatever the page says. Pin one panel and leave the rest following, and a page
  shows a chosen engine beside the aggregate. You can pin two panels to watch two
  engines at once.
- **Per-engine things never aggregate.** Logs, engine identity and anything pinned
  address one engine by endpoint.
- **An engine that has gone away stays visible.** The page still offers it as a choice
  and marks it as absent. A pinned panel whose engine is gone keeps its slot and says
  that the target is missing, rather than silently showing another one.

## Rotating between engines

A wall display that nobody stands at can cycle through the engines on its own. The
rotation control, beside *Page config* in the header, offers off, 3 s, 5 s, 10 s and 20
s. While it runs, every following engine panel on the page steps through **all models**,
then each running engine in turn, then all models again. A bar in the control counts
down to the next step, and each panel names the engine (or *All models*) it is showing.

- **Per browser, not per instance.** The setting lives in this browser's storage. Set it
  once on a kiosk, and it survives reloads and reboots, on every page that browser
  opens. It is never written to the dashboard configuration, so nobody else's screen
  starts moving.
- **Off by default**, and only offered while two or more engines are running. Engines
  that start or stop are picked up on the next step.
- **Only following engine panels move.** Pinned panels, GPU panels and host panels stay
  where they are. Rotation overrides the page's model selection while it runs, and
  starts from whatever the page shows. Turning it off returns the page to its selection.
- **Alarms cover every running engine** while it runs. Each one names its engine,
  whichever engine the page shows at that moment.
- **It pauses while you edit a layout** and starts a fresh countdown after *Save layout*
  or *Discard*.

## Choosing how a panel is drawn

In edit mode, open a panel's settings with the button in its header or with a double
click on the panel. Each choice shows in the panel at once, and *Save layout* stores it
for everyone.

**Chart type** lists the types that the panel's data can fill, so not every panel offers
every type. *Auto* is the one recommended for it:

| Chart type | Offered where the panel has |
| --- | --- |
| Figure | One or more values, except CPU cores |
| Gauge | A full scale, such as a percentage or a power limit |
| Level | A full scale, or many cores |
| Line, Area, Columns | A history |
| Stacked | Parts that add up, such as memory or read and write |
| Heatmap, Cells | Many cores |
| Table | Any value |

The Engine, All engines, GPU events, Expert activity, Inference requests and Logs panels
have one look and offer no chart type.

A panel that is too small for the chosen type shows a denser one, and its settings say
so. The panel goes back to your choice when you enlarge it.

**Series** picks which of the panel's values it shows, for example TTFT alone on the
Latency panel.

**Shorten token totals** writes the panel's totals as `4.6M`. While it is off, a total
such as Generated is written in full, `4,598,242`, wherever the panel can hold it, so
you see it count. A figure gets smaller for the full number. A panel that is too small
for it shows `4.6M`, and its settings say so. Only panels with a token total offer this:
the two throughput panels, Cache and Speculative decoding.

## Limits and alarms

Limits are built in and cannot be changed:

| Value | Warning at | Critical at |
| --- | --- | --- |
| GPU temperature | 70 °C | 85 °C |
| GPU power | 80 % of its limit | 95 % of its limit |
| CPU utilization | 80 % | 95 % |
| Memory in use | 90 % | 95 % |
| KV cache | 70 % | 90 % |
| Swapped requests | none | 1 request |

A value that stays at or above a limit for two seconds colors its panel and appears in
the header, until it is below the limit again. The dashboard sends no notifications.

- **Alarms in the header** list every panel of the page with a value above its limit
  now, worst first. Click one to go to its panel.
- **The status dot beside the clock** is green while values arrive and none is over a
  limit. It is a ring while nothing is known. It becomes a warning or critical icon once
  a value is over a limit or the connection is lost. Click it for the limits of the
  page, the connection and the dashboard's version.

## Choosing colors

**Colors**, the palette button in the header or the phone's menu, sets the colors of the
whole dashboard. Pick a preset, or pick colors of your own for the background, the
accent and each of the eight series colors, as hex or in your browser's color picker.
Everything shows on the page at once, and you can go to another page to see it there.
Nothing is stored until **Save colors**, and then it is stored for everyone. **Discard**
or Escape puts back what was there, and asks first if you made colors of your own.

**One series** can have a color of its own. Choose *Edit layout*, open the settings of
its panel and press the color beside its name. The color holds in this panel only, until
you press **Use everywhere**. **Reset** goes back one step: from this panel's color to
the one used everywhere, and from there to the preset's. *Save layout* stores it. A
series keeps its own color when you pick another preset.

A color that would be hard to read is drawn darker by Day or lighter by Night, and the
settings say so. The amber and red of a crossed limit cannot be changed.

As with every save, the last one wins, for the whole dashboard. If two browsers have it
open, reload before you save in the second one, or it puts back what it loaded.

The presets are Classic, Terra, Dusk, Linen, Garden, Harbor, Slate and three pairs of
[Catppuccin](https://catppuccin.com) flavors. Classic is the default and the plain one:
neutral grays with green in the lead. A preset has a Day and a Night side. With
Catppuccin, Day is Latte, and you pick Frappé, Macchiato or Mocha for Night.

## Model names and logos

The dashboard shows which published model an engine serves and who made it, for every
engine type. An infernix that serves `qwen4-35b-a3b` from
`Qwen4-35B-A3B-NVFP4-FastQ-RHT16-Infernix.infernix` shows Qwen4-35B-A3B and Qwen's logo.
It asks Hugging Face, with these clues, best first:

1. A repo: the one on the engine's command line or in its hub-cache path, what vLLM says
   it loaded, an Ollama model from `hf.co/`, or a served name that is a repo
2. The name of the model file or directory on the engine's command line
3. The name the engine serves the model under, such as Ollama's `qwen3:8b`

A quantized copy or a re-upload counts as the model it is a copy of, and a finetune as
its own maker's model. A name must equal the published one, but for case, separators,
quantization endings, and words commonly left out, such as `instruct`. A name with no
equal stays as it is served, and so does one without a digit, such as the alias
`spark-local-small`.

**A model's name or file name is sent to huggingface.co to find it**, private ones too.
Of a path only the last part is sent, never its directories. The one exception is a
model directory given as a relative path of two parts (`models/my-model`), which looks
like a repo and is sent whole. A model file (`models/my-model.gguf`) never is. Each clue
is asked once per dashboard start, and again after a minute if that failed.

To send nothing at all, set `HF_HUB_OFFLINE=1` in the dashboard's own environment, not
the engine's. The official names, the logos and the model details from Hugging Face then
stay empty, and everything else works.
