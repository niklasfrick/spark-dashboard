---
name: Spark Dashboard
description: Quiet until it matters. Normal is neutral, and saturated colour means a value is outside its limits now.
colors:
  page: "#BABFC2"
  panel: "#DADDDF"
  plot: "#C3C8CB"
  band: "#EDEFF0"
  hover: "#C8CDD0"
  press: "#B6BCC0"
  rule: "#ACB6BB"
  edge: "#737D83"
  ink: "#171C1F"
  ink-2: "#414A4F"
  mark: "#56626A"
  warn: "#EFA000"
  on-warn: "#171C1F"
  crit: "#C0142C"
  on-crit: "#FFFFFF"
  select: "#171C1F"
  on-select: "#EDEFF0"
  night-page: "#0F1214"
  night-panel: "#1D2226"
  night-plot: "#15191C"
  night-band: "#2E363B"
  night-hover: "#2A3136"
  night-press: "#373F45"
  night-rule: "#3C454B"
  night-edge: "#78838A"
  night-ink: "#D3D9DB"
  night-ink-2: "#A3ACB1"
  night-mark: "#87929A"
  night-warn: "#CE910E"
  night-on-warn: "#15191C"
  night-crit: "#D42C3C"
  night-on-crit: "#FFFFFF"
  night-select: "#D3D9DB"
  night-on-select: "#15191C"
typography:
  figure:
    fontFamily: "B612, sans-serif"
    fontSize: "48px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.01em"
  heading:
    fontFamily: "B612, sans-serif"
    fontSize: "18px"
    fontWeight: 700
    lineHeight: "24px"
  title:
    fontFamily: "B612, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "18px"
  body:
    fontFamily: "B612, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "18px"
  label:
    fontFamily: "B612, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
rounded:
  mark: "0px"
  sm: "3px"
spacing:
  xs: "4px"
  gap: "6px"
  sm: "8px"
  md: "12px"
  lg: "16px"
components:
  panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "10px 12px"
  value-warning:
    backgroundColor: "{colors.warn}"
    textColor: "{colors.on-warn}"
    rounded: "{rounded.sm}"
    padding: "3px 7px"
  header-critical:
    backgroundColor: "{colors.crit}"
    textColor: "{colors.on-crit}"
    padding: "10px 12px"
  button:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "32px"
  button-hover:
    backgroundColor: "{colors.hover}"
  button-active:
    backgroundColor: "{colors.press}"
  button-primary:
    backgroundColor: "{colors.select}"
    textColor: "{colors.on-select}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "32px"
  input:
    backgroundColor: "{colors.band}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "0 9px"
    height: "32px"
---

# Design System: Spark Dashboard

## Overview

**Creative North Star: "Quiet until it matters"**

The operator looks at this page for hours and needs it for seconds. It follows high-performance HMI practice from control rooms. A healthy page is grey. A value outside its limits is the only coloured thing on it, so the eye finds it without searching.

These rules decide arguments. When two of them conflict, the lower number wins.

1. **Colour means out of limits, now.** Nothing else gets a saturated colour: not a brand, a series, a button, a link, a delete action, or an excursion that has ended. The one exception is a lost connection.
2. **Draw no range that is not a real limit.** The light band is a claim that values inside it are fine. No limit, no band.
3. **The value is part of every form.** It can be read across a desk, and it sits with the scale that explains it.
4. **State is never colour alone.** It also has an icon, a word and a filled shape.
5. **Lines tell the truth.** No smoothing curve, no hidden spike, no interpolation across a gap, no second y-axis.
6. **The panel's own box decides its detail.** Not the window, not the panel type.
7. **Say what is missing in words.** Never a zero, a dash or an empty plot.

## Colors

Two neutral ramps with the same token names. Day is a clean mid grey, not a white page. Night is chosen for a dark room: soft light ink, no pure black, no neon. It is not Day inverted. The theme follows the system until the operator picks one, and the browser keeps the choice.

| Token | Day | Night | Use |
|---|---|---|---|
| `page` | #BABFC2 | #0F1214 | Behind the panels, the header |
| `panel` | #DADDDF | #1D2226 | Panel, button, menu, popover |
| `plot` | #C3C8CB | #15191C | Plot ground, empty part of a scale |
| `band` | #EDEFF0 | #2E363B | In-range part of a scale, text input |
| `hover` | #C8CDD0 | #2A3136 | Hovered control |
| `press` | #B6BCC0 | #373F45 | Pressed control |
| `rule` | #ACB6BB | #3C454B | Gridline, table rule |
| `edge` | #737D83 | #78838A | Control border, panel outline in edit mode |
| `ink` | #171C1F | #D3D9DB | Text, primary line, pointer, focus ring |
| `ink-2` | #414A4F | #A3ACB1 | Secondary text, axis text, limit lines |
| `mark` | #56626A | #87929A | Columns, level and gauge fill, area wash |
| `series-2` | #4C585F | #99A4AA | Second line |
| `series-3` | #646F76 | #6F7A81 | Third line |
| `part-1` | #4F595F | #7D888F | Bottom part of a stack |
| `part-2` | #6B767D | #626D74 | Second part |
| `part-3` | #828C94 | #4B565C | Third part |
| `heat-1` to `heat-5` | #E3E7E9 #BCC4C9 #929DA3 #68747B #38434A | #23292D #3B454B #59656C #7F8B92 #B4BEC3 | Heatmap, 20 points per step |
| `warn` / `on-warn` | #EFA000 / #171C1F | #CE910E / #15191C | Above the warning limit, now |
| `crit` / `on-crit` | #C0142C / #FFFFFF | #D42C3C / #FFFFFF | Above the critical limit, now |
| `select` / `on-select` | #171C1F / #EDEFF0 | #D3D9DB / #15191C | Primary button, chosen option, text selection |

`mark` and all fills are neutral in both themes. `warn` and `crit` are for fills only. Text on them uses `on-warn` and `on-crit`. Never set text in amber or red. Labels on `part-1` are white in Day and `page` in Night. Labels on `part-2` are white in both.

### State

- **In range:** no colour, no icon, no "OK" badge. The header says "No limit exceeded".
- **Warning:** the value sits on a `warn` plate, with a 1.5 px `on-warn` outline in Day. The subtitle becomes a triangle icon and "Above 70 °C for 1 min 31 s".
- **Critical:** the whole panel header is filled `crit`. The subtitle becomes an octagon icon and "Critical, above 90 % for 4 s". Critical is larger than warning, so the two differ without colour. In a figure, gauge or level the value also has a `crit` plate.
- The header lists every panel with a value outside its limits, worst first. A panel has one entry, for the worst of its values, and a value that two panels show has one too. Each entry is a button that takes the operator to its panel.
- An excursion that ended stays in the plot as a `mark` fill above the limit.
- A state starts after 2 s above the limit and ends with the first reading below it, or at a gap in the data. A shorter spike shows in the plot only. A value without a history takes its state at once and shows no duration. Nothing blinks.
- Limits come from `frontend/src/lib/theme.ts`: GPU temperature 70 and 85 °C, GPU power 80 and 95 % of its limit, CPU 80 and 95 %, memory 90 and 95 %, since a unified host with a model loaded sits at 86 % by design, KV cache 70 and 90 %. Any swapped request is critical, because that count is live. Preemptions are a total since the last reset, so a past one says nothing about now and they have no limit. No other metric has limits today. One busy core is normal work, so cores stay neutral.
- **Only a live figure takes a state.** A retained one, such as a total or a share of all requests since a date, tells of weeks and not of now. It never has a limit, a state or an entry in the header. SLO goodput has targets instead, 90 and 99 %: plain ticks on its scale, without a band, and the worst miss in words ahead of the source, "Combined is below 90 %, Qwen3-32B". Under 300 px wide only those words are there.

## Typography

**All text:** B612, with `sans-serif` as the fallback. Airbus commissioned it for cockpit screens. Its figures stay distinct at small sizes and are all the same width.

**Source:** npm package `@fontsource/b612`, version 6.0.0, the latest stable on npm on 2026-12-26. Licence: SIL Open Font License 1.1. Ship `files/b612-latin-400-normal.woff2` and `files/b612-latin-700-normal.woff2` with the app, plus the licence file. Load no font from another host. Only 400 and 700 exist. Do not use italics.

### Scale

- **Label** (400, 12/16): subtitle, axis, units, table head. No text is smaller.
- **Title** (400, 14/18): panel title. 13 in a small panel, 15 in a wide one, 18/22 in a large one.
- **Body** (400, 14/18): controls, table cells, messages. Keep sentences under 44 characters a line in a panel.
- **Heading** (700, 18/24): sheets and dialogs.
- **Bold** is for values, series names on lines, the current tab and state words.

### Figure ladder

The panel's size picks the figure. Use a size container on the panel. First match wins.

| Panel box | Figure in the header | Unit |
|---|---|---|
| At least 560 x 340 | 64 | 23 |
| At least 400 x 240 | 48 | 17 |
| Narrower than 200 or lower than 150 | 28 | 12 |
| Everything else | 36 | 13 |

**The title comes first.** A figure that would cut the title steps down the ladder, to 28 px, or to 24 and 20 in a small panel. Where that is not enough, it goes below the title. The same holds for the words under the title that must stay whole: a crossed limit, and what a value is out of. The panel's own controls take their room first. A figure under a title steps down until it fits the panel, and in the narrowest one leaves its unit out. No default title is cut in a panel of 2 by 1 cells or larger on a 1280 x 800 screen.

The body forms fit their own box and round down to 4 px. **Figure:** up to 44 % of the panel's height. **Level:** up to 29 %. **Gauge:** up to 80 % of the inner radius. The minimum is 28 px in a panel and 20 px inside a small half gauge.

**Nothing moves with a value.** The form, its density, the figures in the header, their place and their size follow from the panel's box, the form, the series shown and what the engine or the device reports at all. They never follow from a current value, its unit, a pending reading or a state. So room is kept for the longest text a series can have: `999.9 MB/s`, `999,999 tok/s`, the words "No reading". A state's plate and icon stand in room the panel already has.

B612 sits high in its line box, so move a figure down by 6.5 % of its size to centre it. Several figures in one header are 72 % of the ladder step. Sentence case everywhere. A space before the unit: `92 %`, `75 °C`, `1,102 tok/s`. From a thousand up every number, in a figure, on a scale, in a note or in a table, has commas and no decimals. A number beside a value leaves the unit to it, unless the unit of the series can change: a peak of `4.20 s` beside `210 ms`. Such a series says its unit with every number, also when two of them are the same. A value with a full scale keeps the unit of that: `0.9 GB` of `128 GB`. A scale without one is compact from 10,000: `15K`.

## Layout

- The page is a 12 by 8 grid that fills the viewport. Gap 6 px. Page margin 8 px. Header 48 px.
- The header reads: the product, the page tabs, the alarms, the controls, the clock. **The tabs come before the alarms.** The current page's tab is always whole. Where the row is short, the alarms fold first, into "5 more" and at last into "6 alarms", with the state of the worst one. Then the other tabs fold into "4 more". Under 1200 px wide the alarms have a line of their own. Under 1024 px the product's name goes.
- Panel padding is 10/12 px. Small: 8/10. Large: 14/16.
- Header to plot is 10 px, 5 when small, 14 when large.
- Line weights: 1 px for rules, borders and gridlines, 1.5 px for limits and ticks, 1.75 px for second and third series, 2.25 px for the primary line, 2 px for focus, selection and popover borders.

### Panel anatomy

| Panel | Header | Plot |
|---|---|---|
| **Small**, under 200 wide or 150 high | Title and value. No subtitle. A state icon goes at the end of the title's line, which does not move. Under 200 wide, the value goes below the title. | The mark and the pointer. Under 180 wide or 64 high the plot has no axis text. |
| **Medium** | Title and subtitle left, value right | Scale numbers right, clock times below, the peak note if it fits |
| **Wide**, from 400 x 240 | The same, larger | Limits are also named: "70 warning" |
| **Large**, from 560 x 340 | The same, larger | The same, larger |

The subtitle names the source: "GPU 0", "Qwen3-32B". A combined figure says so there. Beside several figures it is shown whole: they shrink for it, down to 20 px. A name that does not fit ends in dots, with all of it on hover, and what the value is out of stands whole after it. A state message leaves out what does not fit, how long first and then above what, and has it on hover. Under 300 px wide, a state message drops its duration, and the name of its series where a panel has several.

A panel's own controls stand beside the titles, never higher than those: the latency statistic, the SLO targets, the date the retained figures count from. Under 300 px wide the date becomes an icon. A small panel has no controls, and edit mode puts its own in their place.

### Phone

At 640 px wide or less, the page is one scrolling column in reading order. The header is 56 px and stays at the top. Alarms are 44 px buttons below it, in two lines at the most: the worst one, then the next one beside a button that counts the rest. Controls are at least 44 px. Panels are 220 px high, 116 for a one-row panel, 300 for four rows of small multiples. A panel uses the same size rules, so it needs no phone version.

## Elevation & Depth

Flat. No shadows, gradients or blur. Depth is tone: `page`, then `panel`, then `plot`, with `band` the lightest. A menu or popover floats by a 2 px `ink` border.

## Shapes

One radius, 3 px, for panels, plates and controls. 2 px inside a menu. Marks have square ends, because a rounded top hides where a column meets a limit. Icons are drawn on a 24 grid with a 1.5 px stroke, shown at 16 px, or 22 px in the chart type picker. Icons never use a text character.

## Components

### What every chart shares

- **Scale.** Starts at zero. Its top is the full scale if there is one. Otherwise it is the window's peak rounded up to 1, 1.5, 2, 3, 4, 5, 6, 8 or 10 times a power of ten. Where all of it was zero, the scale has its zero and nothing else. Without a reading there is no scale and no plot.
- **Ticks.** With limits: zero, warning, critical. Without: zero, half, top, and one gridline at half. Drop a label that would come within 14 px of another. The lower one stays. Two limits that close are moved 14 px apart instead, where the zero below them keeps its room: a small header says only "Critical", and the number is then beside the plot.
- **In-range band.** `band` from zero to the warning limit, only where a limit exists.
- **Limit line.** 1.5 px, dashed 6 on 4 off, `ink-2`, full width. Its number stands at the right end.
- **Clock.** Whole minutes, 12 px, every minute, or every second minute if a minute is under 42 px wide. Ticks move with the data. Drop a label that would be cut off.
- **Pointer.** A 10 x 12 px triangle outside the scale, pointing into it at the current value. It is the same sign in every form with a scale. It takes the state colour.
- **Peak note.** A ring on the highest reading and "Peak 97 at 12:11". The label takes the first place free of the line and the plot edge. If there is none, the ring stands alone. No note if the peak is less than 12 s old.
- **Excess.** The area between the limit and the line. Amber above warning and red above critical for the excursion still running, `mark` for earlier ones.

### Honest lines

Whole-number sources, sampled twice a second, draw stairs the machine never made. Draw them in two steps.

1. **Undo the rounding.** Where two runs of equal readings differ by one step, the line crosses at the halfway point between them. A larger change is a real jump and stays one. The line never leaves a reading by more than half a step.
2. **One point per 2 px.** The point is the mean of its slice of time. An envelope in `mark` at 35 % shows the lowest and highest raw reading in that slice, so no spike is lost. Slices start at fixed times, so a moving line does not shimmer.

Join points with straight segments. No splines. A gap in the data is a gap in the line. The peak, the limits and the reading line use raw readings.

### Chart forms

The panel settings offer only the forms the data supports. **Auto** is the form recommended for the panel type. A small box simplifies an automatic form and a chosen one by the same rules. A chosen form that does not fit falls to a denser one, and it returns when the box grows. The settings say what to do: "Too small for columns with 2 series. Show one series or enlarge the panel."

| Form | Use it for | Needs |
|---|---|---|
| Figure | One value read from far away | Any single metric |
| Gauge | Closeness to a full scale | A full scale |
| Level | The same in a flat box, or a row of them | A full scale |
| Line | A trend. The default | History |
| Area | A trend where the amount matters, such as throughput | History |
| Columns | Counts and averages per slice of time | History |
| Stacked area | Parts of one whole, up to 3 | Parts with one unit |
| Heatmap | Many alike things, such as cores | 8 or more series of one unit |
| Cells | The same things right now, one cell each | 8 or more series of one unit |
| Table | Exact values, mixed units | Anything |

- **Figure.** The value at the left, centred in height. Below it, low, peak and average of the window. *Smaller:* average goes under 260 px wide or where the row has no room for it, then low, then the row goes under 150 high. Several are a tile each, as wide as the longest name and value, or a table where that does not fit.
- **Gauge.** A 240 degree arc, 15 % of the radius thick, `plot` ground and `band` in range. The fill is 44 % of the arc's thickness, in `mark` or the state colour. The pointer touches the inside of the arc and a 2.5 px `ink` line crosses the arc there, so the reading ends on the scale. The value and unit are in the centre. Numbers stand outside. *Smaller:* under 240 px of plot the limits move below as text. Under 100 px high it is a half arc with the value inside and no numbers.
- **Level.** The value above a horizontal scale of 10 to 72 px. Same ground, band, fill and pointer as the gauge. Limits are ticks with numbers below, and names from 380 px, and without limits the half where it has room. Several are one row each: name, scale, value, or the scale below the other two where it would be under 96 px long. *Smaller:* in a low, wide panel the value moves to the header. Under 44 px of plot the numbers go.
- **Line.** 2.25 px, `ink`, round joins. *Smaller:* the peak note goes, then the axis text, then only the line, band, limits and pointer stay.
- **Area.** The line plus a `mark` wash at 30 % down to zero. The scale always starts at zero. *Smaller:* as line.
- **Columns.** Each is the mean of a slice of 2, 5, 10, 15, 20, 30 or 60 s that starts on the clock, so a closed column never changes. The slot is at least 11 px, 6 when small, with 2 px between columns. A slice that read zero is 1 px high, so it is not taken for one without data. The slice still filling is hollow. The part above a limit is split off and coloured like excess. *Smaller:* wider slices.
- **Stacked area.** `part-1` at the bottom, 2 px of ground between parts, names inside at the left. The part the limits judge is at the bottom, has the `ink` line on its top edge and gives the header its value. What is left is empty scale. *Smaller:* names go.
- **Heatmap.** One row per core, one column per slice of time, 1 px between cells, five steps with a key. Higher is darker by day and lighter by night. The header shows the busiest, and the subtitle says so. *Smaller:* under 4 px a row or 180 px wide it becomes one cell per core for now.
- **Table.** One row per series: name, now, average, peak. Numbers right-aligned and tabular, "now" bold at 20 px. Rows are 28 px, 40 when large, with 1 px rules. *Smaller:* average and peak go, then the note of what a value is out of, then the head and the rules, at 19 px a row or up to 28 where there is height. Where a name still does not fit, it goes over its value, in two lines if it needs them. A name is never cut. Rows that do not fit are scrolled to, and none is cut in half. Events, logs and loaded models are lists in the same style. Their entries are history, so they are neutral. In a list only the name of a model may end in dots, with all of it on hover. Under 420 px wide an event has its detail below it, and under 240 a loaded model its size. Each column of figures has room for "Not reported" and "No reading". An engine that does not answer says "Health check failed", and below its facts what it failed on. A log shows whole lines only.

### Several series

- **Which ones.** All of a panel's series, until the operator picks. Where some are parts of another, as memory in use is made of GPU, CPU and cache, only the stacked area and the table show them all. Every other form shows the sum alone, and ticking a part adds it. The settings tick what is drawn.
- **Up to 3, same unit, no limits:** overlay them. `ink` at 2.25 px, then `series-2` and `series-3` at 1.75 px. Write each name at its line's end. If names collide, move them apart and join each to its line with a thin leader. The header keeps a line key, name and value for each. The scale moves to the left.
- **More than 3, different units, or a series with limits:** small multiples. One row each with its name, value and own scale from zero. All rows share one clock at the bottom, and its gridlines run through every row. A plate keeps 4 px from the name over it.
- **Never two y-axes.** A row's scale loses its numbers before its name is cut. Under 200 px wide, or where a row would be under 28 px high, a plot under 60 px wide or the header cannot hold every figure at 16 px, show the names and values as a list with no plot.
- **Totals.** A count without a history or a full scale has no place in a trend, a gauge or a level. It stands in one 28 px line under it, 12 px name and 14 px bold value. The line goes under 200 px of panel height. One that does not fit is left out, and on hover.

### Reading line

Moving over a time chart puts a 1 px `ink` line at that time on every time chart, with a dot on each reading. The hovered chart's tag shows the time and the value. The others show the value. Tags are `ink` with `panel` text at the top of the plot, right of the line, or left if it does not fit. Header values keep showing now. Peak notes hide while the line is up. Keyboard: a focused chart moves the line with Left and Right, changes the row of small multiples with Up and Down, and clears the line with Escape. Touch: press and drag sideways.

### Missing data

The panel keeps its slot, title and subtitle. A bold state name goes at the top of the body, then one sentence with the reason and the remedy. A small panel keeps the state name only.

One series without a value, in a panel that has others, says so where its value would be. "Not reported" has no plot and no scale. A reading to come keeps both, empty: "No reading yet" until a request of the engine has counted, "No reading now" after, and "No reading" where that is all the room there is. A count that is only shown above zero, swapped or preempted requests, leaves its place empty until then. The name and these words are never cut in a panel of 2 by 2 cells or larger on a 1280 x 800 screen.

- **No reading yet**, or **No reading now** of an engine that has counted requests: "Figures appear with the next request." During warmup: "The dashboard leaves out warmup requests. Figures appear after them." Never that there were no requests, because the dashboard does not count all of them. Totals above zero stay.
- **Not reported:** "infernix on port 8001 does not report prefix cache."
- **No engine:** "No inference engine is running on this host. This panel fills when one starts."
- **Engine not found:** "No engine at 127.0.0.1:8002. Pick another source in the panel settings."
- **Metrics off:** "Relaunch it with `--metrics`." Name the flag.
- **Key needed:** the engine refused the dashboard. Name the key to set.
- **Warming up:** words until the first reading. After it, the line starts where the data starts.
- **Connection lost:** the header says so on a `crit` plate, with the time of the last values. All state colour leaves the panels, because nothing is known about now. Figures go to `ink-2` at 400.

### Controls

32 px high, 1 px `edge` border, 3 px radius, 14 px text. The same states everywhere:

| State | Button, select, input, option | Primary or chosen |
|---|---|---|
| Default | `panel`, or `band` for a text input | `select` with `on-select` |
| Hover | `hover`. A text input stays `band` and gets an `ink` border | `ink-2` |
| Focus | 2 px `ink` ring, 2 px away | the same ring |
| Active | `press` | `mark` |
| Disabled | 45 % opacity, `not-allowed` cursor | the same |

- **Quiet button:** no border or ground until hover. For icon buttons and Remove panel.
- **Tabs:** `ink-2` text on the page. Current is a `panel` ground with bold `ink`. Active is `band`.
- **Segmented control:** one border, 1 px dividers, chosen part in `select`.
- **Menu:** 32 px rows, a check on the chosen row, unavailable rows disabled with the reason in the row.
- **Removing** is a quiet button with a trash icon and clear words, with Undo after it. It is not red.

### Edit mode

The header becomes the edit bar: the page name, "Charts are paused at 12:11:52", the live alarms, Add panel, Discard and Save layout. Only Save layout is primary. Every panel gets a 1 px `edge` outline and a grab cursor. The selected panel gets a 2 px `ink` outline and 11 px square handles on its corners.

A panel in edit mode has a settings button and a remove button in its header. Under 240 px wide it has the settings button alone. The figure shrinks to make room, or goes until editing ends, and nothing below the header moves.

Panel settings open beside the selected panel, never over it, 344 px wide. In order: title, chart type as icon tiles in rows of 4, the series shown, time window, source, then Remove panel and Done. A control that would change nothing is not shown. A choice shows in the panel at once.

### Motion

Motion only shows a change. Ground and border colours change over 150 ms, a state plate over 200 ms. Menus and popovers open in 150 ms. A panel that moves in edit mode takes 200 ms. All use ease-out. Values never count up, lines never animate in, and nothing moves on page load. With `prefers-reduced-motion`, there are no transitions.

### Accessibility

- Text has at least 4.5:1 against its real ground. Lines, fills with meaning and control borders have at least 3:1.
- Three things are below 3:1 on purpose. Amber by day has an `ink` edge, a word and an icon. `part-3` has a name and a gap. Low heatmap steps have a key and a table.
- Every chart has a text name with the metric, window and current value. Table is offered for every panel.
- Alarms are a live region. Announce a change of state, not each value.
- A thin mark is never the hover target. The whole plot is.

## Do's and Don'ts

### Do:
- **Do** ask "does the operator need to act?" before using a colour. If not, it is grey.
- **Do** check a new screen healthy first. It should look calm and a little dull.
- **Do** drop detail in the order given when a box is small. Never shrink text below 12 px.
- **Do** check both themes. A token needs a value in each.

### Don't:
- **Don't** draw a "usual" range, a trend arrow or a green "healthy" mark.
- **Don't** colour series, engines, GPUs or page tabs. Show provider pictures in grey.
- **Don't** use a legend box where a name fits on the line.
- **Don't** put a panel inside a panel, or a coloured stripe on a panel's edge.
- **Don't** hide the value behind hover, and don't blink, pulse, glow or count up.
