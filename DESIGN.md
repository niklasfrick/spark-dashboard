---
name: Spark Dashboard
description: Plain grounds, and colored by what is measured. Amber and red are kept for a value outside its limits now.
colors:
  page: "#DCDCDC"
  panel: "#F5F5F5"
  plot: "#E8E8E8"
  band: "#FFFFFF"
  hover: "#E8E8E8"
  press: "#D8D8D8"
  rule: "#CFCFCF"
  edge: "#808080"
  ink: "#1A1A1A"
  ink-2: "#4F4F4F"
  warn: "#EFA000"
  on-warn: "#171C1F"
  crit: "#C0142C"
  on-crit: "#FFFFFF"
  ok: "#176E32"
  select: "#4A7A00"
  on-select: "#FFFFFF"
  c1: "#5D9300"
  c2: "#2B5BD1"
  c3: "#E74394"
  c4: "#9061F9"
  c5: "#08957F"
  c6: "#D95F00"
  c7: "#7D6201"
  c8: "#198CB8"
  night-page: "#08080A"
  night-panel: "#151519"
  night-plot: "#1F1F24"
  night-band: "#2B2B31"
  night-hover: "#222227"
  night-press: "#2E2E34"
  night-rule: "#303036"
  night-edge: "#71717A"
  night-ink: "#E4E4E7"
  night-ink-2: "#A1A1AA"
  night-warn: "#CE910E"
  night-on-warn: "#15191C"
  night-crit: "#D42C3C"
  night-on-crit: "#FFFFFF"
  night-ok: "#4AC26B"
  night-select: "#69BC05"
  night-on-select: "#08080A"
  night-c1: "#76B900"
  night-c2: "#4992F2"
  night-c3: "#EC4899"
  night-c4: "#874EFF"
  night-c5: "#08B598"
  night-c6: "#FF692D"
  night-c7: "#FACC15"
  night-c8: "#09B7DC"
typography:
  figure:
    fontFamily: "Nunito Sans, sans-serif"
    fontSize: "48px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.01em"
  heading:
    fontFamily: "Nunito Sans, sans-serif"
    fontSize: "18px"
    fontWeight: 700
    lineHeight: "24px"
  title:
    fontFamily: "Nunito Sans, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "18px"
  body:
    fontFamily: "Nunito Sans, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "18px"
  label:
    fontFamily: "Nunito Sans, sans-serif"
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

**Creative North Star: "Every measure has its color, and trouble has two"**

The operator looks at this page for hours and needs it for seconds. For the hours it is calm, and colored by what is measured, also when the host is idle. For the seconds it follows high-performance HMI practice from control rooms: a value outside its limits fills a header or a plate in amber or red, with an icon and words. Nothing else on the page looks like that, so the eye finds it without searching.

These rules decide arguments. When two of them conflict, the lower number wins.

1. **Amber and red mean out of limits, now.** Nothing else is given them: not a brand, a button, a delete action, or an excursion that has ended. No preset gives a series the alarm colors themselves, and only an alarm fills a plate or a header. The one exception is a lost connection. Every other color says what is measured, and the operator may change it. Only the green of the status dot does neither.
2. **Draw no range that is not a real limit.** The light band is a claim that values inside it are fine. No limit, no band.
3. **The value is part of every form.** It can be read across a desk, and it sits with the scale that explains it.
4. **State is never color alone.** It also has an icon, a word and a filled shape.
5. **Lines tell the truth.** No smoothing curve, no hidden spike, no interpolation across a gap, no second y-axis.
6. **The panel's own box decides its detail.** Not the window, not the panel type.
7. **Say what is missing in words.** Never a zero, a dash or an empty plot.

## Colors

A **color preset** gives the grounds, the accent and eight series colors, each for Day and for Night. **Classic** is the default, and the plain one: neutral grounds, green in the lead, and no tint behind a chart. Its Night has the colors of the dashboard before the redesign, moved only as far as the rules below take. Its Day is the same idea in light grays. In no preset is Night an inverted Day. The theme follows the system until the operator picks one, and the browser keeps the choice. The preset and the operator's own colors are part of the dashboard, so every screen shows the same.

| Preset | What it is |
|---|---|
| **Classic** | Plain. Neutral grays, with green in the lead |
| **Terra** | Warm sand, with terracotta in the lead |
| **Dusk** | Vivid. Rose by day, plum by night |
| **Linen** | Calm. Light paper and soft colors |
| **Garden** | Sage green with flower colors |
| **Harbor** | Cool. Blue-gray with sea colors |
| **Slate** | Grays. Color only for alarms |
| **Latte and Frappé**, **Latte and Macchiato**, **Latte and Mocha** | Catppuccin. Latte by day, the other flavor by night |

All values are in `frontend/src/lib/color/presets.json`. These are Classic's:

| Token | Day | Night | Use |
|---|---|---|---|
| `page` | #DCDCDC | #08080A | Behind the panels, the header |
| `panel` | #F5F5F5 | #151519 | Panel, button, menu, popover |
| `plot` | #E8E8E8 | #1F1F24 | Plot ground, empty part of a scale |
| `band` | #FFFFFF | #2B2B31 | In-range part of a scale, text input |
| `hover` | #E8E8E8 | #222227 | Hovered control |
| `press` | #D8D8D8 | #2E2E34 | Pressed control |
| `rule` | #CFCFCF | #303036 | Gridline, table rule |
| `edge` | #808080 | #71717A | Control border, panel outline in edit mode |
| `ink` | #1A1A1A | #E4E4E7 | Text, pointer, focus ring |
| `ink-2` | #4F4F4F | #A1A1AA | Secondary text, axis text, limit lines |
| `select` / `on-select` | #4A7A00 / #FFFFFF | #69BC05 / #08080A | The accent: primary button, chosen option, current page tab, text selection |
| `warn` / `on-warn` | #EFA000 / #171C1F | #CE910E / #15191C | Above the warning limit, now |
| `crit` / `on-crit` | #C0142C / #FFFFFF | #D42C3C / #FFFFFF | Above the critical limit, now |
| `ok` | #176E32 | #4AC26B | The status dot while nothing is wrong, and nothing else |

- **Grounds**, `page` to `edge`, are one hue. A preset fixes how light each is, and a ground color of the operator's own never changes that, so text reads as well on it.
- **Ink** is all text. Text never wears a series color, the accent, amber or red.
- **The accent** is what the operator can press or has chosen. It is never warm, because it stands beside the alarms in the header. Focus rings stay `ink`. An operator may still pick one that looks like an alarm. It is then an edge and not a fill, see "Controls".
- **`warn` and `crit`** are the same in every preset, and for fills only. Text on them uses `on-warn` and `on-crit`.

### Catppuccin

The values are those of the [Catppuccin palette](https://github.com/catppuccin/palette) 1.8.0, so that who uses it elsewhere knows it here. Latte is its only light flavor, so it is the Day of all three.

| Token | Latte | Frappé, Macchiato | Mocha |
|---|---|---|---|
| `page`, `panel` | Crust, Base | Crust, Base | Crust, Base |
| `plot`, `band` | Mantle, Base | Mantle, Surface 0 | Surface 0, Surface 1 |
| `hover`, `press` | Crust, Surface 0 | Surface 0, Surface 1 | Surface 0, Surface 1 |
| `rule`, `edge` | Surface 0, Overlay 2 | Surface 1, Overlay 1 | Surface 2, Overlay 1 |
| `ink`, `ink-2` | Text, Subtext 1 | Text, Subtext 1 | Text, Subtext 1 |
| `select`, `on-select` | Mauve, Base | Mauve, Crust | Mauve, Crust |

- **The eight** are Mauve, Sky, Peach, Blue, Green, Pink, Yellow and Teal. Red and Maroon are left out, because they look like a critical alarm.
- **Mocha's plots are lighter than its panels.** Its Mantle is near black, and a tint does not show on it.
- **Five values are changed**, all in Latte. They had less than 3:1 as a line, and are darkened no further than that takes: Sky #04A5E5 to #038DC4, Peach #FE640B to #E25703, Green #40A02B to #36971F, Pink #EA76CB to #CB5AAE, Yellow #DF8E1D to #BA7302.
- **The dark flavors are pastels**, so their eight are closer to each other and to amber than those of the other presets. `presets.test.ts` holds them to lower distances, and says which.

### Series colors

A series wears one of the eight by what it measures. `descriptions.ts` says which.

| Slot | In Classic | Day | Night | May be warm |
|---|---|---|---|---|
| 1 | Green | #5D9300 | #76B900 | yes |
| 2 | Blue | #2B5BD1 | #4992F2 | |
| 3 | Pink | #E74394 | #EC4899 | yes |
| 4 | Violet | #9061F9 | #874EFF | |
| 5 | Teal | #08957F | #08B598 | |
| 6 | Orange | #D95F00 | #FF692D | yes |
| 7 | Yellow | #7D6201 | #FACC15 | yes |
| 8 | Cyan | #198CB8 | #09B7DC | |

- **A series keeps its color** in every chart type, on every page, and whichever other series are shown or hidden. The same measure has the same slot in every panel type, and no two series of one type share a slot. The sum of a stack is a series of its own. Its line is `ink` where it lies on the parts, since no color stands out from all of them.
- **Slot 1 covers the most area:** utilization, live throughput, active requests, read and receive.
- **A series with limits wears 2, 4, 5 or 8.** Its chart can show amber and red, and so they never sit beside a warm line.
- **All eight cannot be told apart by everyone.** So every line also has its name. Colors that share a plot by default are held apart, also for a dichromat, and `presets.test.ts` checks it.
- **Tint.** A plot, its band, a gauge's track and a level's track take the hue of the panel's first series, at the ground's own lightness. In rows each row takes its own. How strong the tint is belongs to the preset. Classic and Slate have none.
- **A tint is never dark red.** By night, a hue from pink over red to orange goes to plum, at 320 degrees, or to orange-brown, at 60, whichever is nearer. A calm panel must not look like trouble. The line keeps its color.
- **A part of a stack** is a large fill. By day it is the series color let down with `band`, 62 % color, and its name is `ink`. By night it is solid, and its name is black or white, whichever reads better.
- **A heatmap and cells** use five steps of their series color, from the tinted ground, so that an idle host shows its color too. More is darker by day and lighter by night.
- **A key**, a short mark in the series color, stands beside a name where a panel has several series. It is the only color in a table or a figure.
- **With the connection lost**, series go to `ink-2`.

### The operator's own colors

The operator may pick another preset, a ground, an accent, any of the eight, and a color for one series, in one panel or everywhere. The most specific choice wins: the panel's, then the series' everywhere, then the slot. Alarm colors and `ok` are not a choice, and are the same in every preset.

A choice is stored as it was picked. What is drawn has at least 3:1 on every plot, band and panel, in any tint: a color that has less is darkened by day or lightened by night, no further than that takes, and keeps its hue. The settings say so. A color close to amber or red is allowed, with a note, because an alarm never relies on its color alone.

### State

- **In range:** no amber or red, no icon, no "OK" badge. The status dot is green, and the words "No limit exceeded" are behind it.
- **The status dot** stands beside the clock, 10 px in a button of 28 px, 44 on a phone. It is a green dot while values arrive and none is outside its limits, a ring in `ink-2` while nothing is known, the icon of the worst state on the page, and the octagon once the connection is lost or no new values come. So its shape says the state too. Choosing it opens three lines, which stay live: the limits of this page, the connection, and the version of the dashboard.
- **Warning:** the value sits on a `warn` plate, with a 1.5 px `on-warn` outline in Day. The subtitle becomes a triangle icon and "Above 70 °C for 1 min 31 s".
- **Critical:** the whole panel header is filled `crit`. The subtitle becomes an octagon icon and "Critical, above 90 % for 4 s". Critical is larger than warning, so the two differ without color. In a figure, gauge or level the value also has a `crit` plate.
- The header lists every panel with a value outside its limits, worst first. A panel has one entry, for the worst of its values, and a value that two panels show has one too. Each entry is a button that takes the operator to its panel.
- An excursion that ended stays in the plot as a fill above the limit, in the series color at 75 %.
- A state starts after 2 s above the limit and ends with the first reading below it, or at a gap in the data. A shorter spike shows in the plot only. A value without a history takes its state at once and shows no duration. Nothing blinks.
- Limits come from `frontend/src/lib/theme.ts`: GPU temperature 70 and 85 °C, GPU power 80 and 95 % of its limit, CPU 80 and 95 %, memory 90 and 95 %, since a unified host with a model loaded sits at 86 % by design, KV cache 70 and 90 %. Any swapped request is critical, because that count is live. Preemptions are a total since the last reset, so a past one says nothing about now and they have no limit. No other metric has limits today. One busy core is normal work, so cores have no limits.
- **A series color never fills a plate, a header or an icon, and an alarm color never draws a series.** Critical is the only filled header. Both states carry an icon and words, and both are listed in the page header.
- **Only a live figure takes a state.** A retained one, such as a total or a share of all requests since a date, tells of weeks and not of now. It never has a limit, a state or an entry in the header. SLO goodput has targets instead, 90 and 99 %: plain ticks on its scale, without a band, and the worst miss in words ahead of the source, "Combined is below 90 %, Qwen3-32B". Under 300 px wide only those words are there.

## Typography

**All text:** Nunito Sans, with `sans-serif` as the fallback. Its strokes end round and its bowls are open, which gives a page of figures warmth. Its figures are all the same width without a setting, so a canvas measures what the page draws. The lowercase l has a tail, the capital I has none, and the zero is narrower than the O, so a model's name reads right: `qwen4-35b-a3b`.

**Source:** npm package `@fontsource/nunito-sans`, version 6.0.1, the latest stable on npm on 2026-12-27. Licence: SIL Open Font License 1.1. Ship the latin files of 400 and 700 with the app, 29 kB together, plus the licence file. The `extra` files of both weights hold signs such as ≤, under 5 kB each, and a browser fetches one only for a page that shows such a sign. Load no font from another host. Use only 400 and 700. Do not use italics.

**Loading:** the page preloads latin 400, latin 700 and extra 400, and the app waits for them for at most 300 ms before it draws anything. All room for text is measured in this face, and a fallback has other widths. A file that stalls must not keep the values off the page, so the fallback stands in for it, and every panel is laid out anew once the file is here.

**Kerning is off,** on the page and where text is measured. The face pulls the letter after a slash under it, and every rate has one: `tok/s`, `KB/s`.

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

Nunito Sans sits a little high in its line box, so move a figure down by 2.5 % of its size to centre it. Several figures in one header are 72 % of the ladder step, or 16 px where each has a row of its own, 14 in the narrowest panel. Sentence case everywhere. A space before the unit: `92 %`, `75 °C`, `1,102 tok/s`. From a thousand up every number, in a figure, on a scale, in a note or in a table, has commas and no decimals. A number beside a value leaves the unit to it, unless the unit of the series can change: a peak of `4.20 s` beside `210 ms`. Such a series says its unit with every number, also when two of them are the same. A value with a full scale keeps the unit of that: `0.9 GB` of `128 GB`. A scale without one is compact from 10,000: `15K`.

**A total of tokens is seen to count.** `4.6M` stands still for 100,000 tokens, so the total is written in full wherever the panel can hold it: `4,589,351`. Room is kept for nine digits, or for up to twelve where more fit, whatever the total reads, so nothing moves as it grows. Without room for nine digits, or with more digits than there is room for, it is `4.6M`. The settings of a panel can have its totals always short.

- **In a figure** only size is lost, so the figure gets smaller for it, down to 28 px. It is as large as nine digits fit, and never smaller for a tenth: without room for that one at this size, a billion is `1B`. Several figures get smaller together, because a larger one would read as a larger value. Their grid stays.
- **In a table, or in the line under a form,** the names, the average, the peak and the marks take their room first. No column goes for a total.

## Layout

- The page is a 12 by 8 grid that fills the viewport. Gap 6 px. Page margin 8 px. Header 48 px.
- The header reads: the logo and the product's name, the page tabs, the alarms, the controls, the status dot, the clock. **The tabs come before the alarms.** The current page's tab is always whole. Where the row is short, the alarms fold first, into "5 more" and at last into "6 alarms", with the state of the worst one. Then the other tabs fold into "4 more". Under 1200 px wide the alarms have a line of their own, and without an alarm there is no line. The logo shows from 1320 px, and the product's name from 1024, so that neither takes the room of a tab in a smaller window.
- Panel padding is 10/12 px. Small: 8/10. Large: 14/16.
- Header to plot is 10 px, 5 when small, 14 when large.
- Line weights: 1 px for rules, borders and gridlines, 1.5 px for limits and ticks, 2.25 px for the first line of a plot, 1.75 px for the others, 2 px for focus, selection and popover borders.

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

At 640 px wide or less, the page is one scrolling column, in reading order until the operator gives it another. The header is 56 px and stays at the top. It has the menu, the page's name, the status dot and the clock. Alarms are 44 px buttons below it, in two lines at the most: the worst one, then the next one beside a button that counts the rest. Without an alarm the panels start right under the header. Controls are at least 44 px. Panels are 220 px high, 116 for a one-row panel, 300 for four rows of small multiples. A panel uses the same size rules, so it needs no phone version.

### The public dashboard

The editor of the public dashboard looks like the private one, so a banner names it for as long as it is open, in edit mode too. It stands under the header, on `panel`, with a globe, "**Public dashboard.** Anyone can see it on port 3001.", and at the right two underlined links, "Open public address" and "Back to private dashboard". It is as calm as a panel, because it reports no fault, and never amber. On a phone it has one line of 12 px, stays under the header while the page scrolls, and its links are rows in the menu.

In the private dashboard a globe leads there. It is the first of the icon buttons in the header, before the theme, and only there while the server has a public dashboard. On a phone it is a row in the menu.

What a visitor sees has the same header without what changes the dashboard: the tabs, the alarms, the engine rotation, the theme, the status dot and the clock. A panel that has nothing to show says why, and leaves out what the operator could do about it.

## Elevation & Depth

Flat. No shadows, gradients or blur. Depth is tone: `page`, then `panel`, then `plot`, with `band` the lightest. A menu or popover floats by a 2 px `ink` border.

## Shapes

One radius, 3 px, for panels, plates and controls. 2 px inside a menu. Marks have square ends, because a rounded top hides where a column meets a limit. Icons are drawn on a 24 grid with a 1.5 px stroke, shown at 16 px, or 22 px in the chart type picker. Icons never use a text character.

### Logo

A trace whose last reading is a spark. The trace enters from the left edge, because history goes on outside the window, and climbs into the middle of a spark with six rays. It is the sixth ray itself. Every line runs level or at about 60 degrees, with square ends and sharp corners.

| Drawing | File | Where |
|---|---|---|
| **The full drawing**, above 20 px | `frontend/public/logo.svg` | The README, 128 px large |
| | `frontend/public/apple-touch-icon.png` | A phone's home screen. 180 px, on a square and opaque ground, because iOS cuts the corners itself and turns transparency black |
| **The small drawing**, 16 to 20 px | `frontend/public/favicon.svg` | The browser tab. A larger spark, whose level ray is exactly two pixels high at 16 px |
| **One color**, without a ground | `LogoMark.tsx` | The header from 1320 px, 20 px large, raised by 2 px so that the trace runs in on the line the name stands on |

- **Colors.** The ground is #151519, the trace #E4E4E7 and the spark #76B900: `panel`, `ink` and the first series color of Classic's Night. Ink is what was, green is now. They are the same in every preset and in both themes.
- **In the header it is all `ink`**, like the name beside it. The accent is for what the operator can press, and the logo is no button.
- **Don't** show the spark without its trace. Alone it is an asterisk, and other brands have one with six rays.
- **Don't** move the trace away from the left edge of its ground. Don't recolor it by preset, or give it amber or red. Don't add a gradient, a glow or motion. Don't use `logo.svg` at 20 px or less, where its spark clogs.

## Components

### What every chart shares

- **Scale.** Starts at zero. Its top is the full scale if there is one. Otherwise it is the window's peak rounded up to 1, 1.5, 2, 3, 4, 5, 6, 8 or 10 times a power of ten. Where all of it was zero, the scale has its zero and nothing else. Without a reading there is no scale and no plot.
- **Ticks.** With limits: zero, warning, critical. Without: zero, half, top, and one gridline at half. Drop a label that would come within 14 px of another. The lower one stays. Two limits that close are moved 14 px apart instead, where the zero below them keeps its room: a small header says only "Critical", and the number is then beside the plot.
- **In-range band.** `band` from zero to the warning limit, only where a limit exists.
- **Limit line.** 1.5 px, dashed 6 on 4 off, `ink-2`, full width. Its number stands at the right end.
- **Clock.** Whole minutes, 12 px, every minute, or every second minute if a minute is under 42 px wide. Ticks move with the data. Drop a label that would be cut off.
- **Pointer.** A 10 x 12 px triangle outside the scale, pointing into it at the current value. It is the same sign in every form with a scale. It is `ink`. In a state it takes the state color with an `ink` edge, because by day amber alone is too weak and a series may be warm.
- **Peak note.** A ring on the highest reading and "Peak 97 at 12:11". The label takes the first place free of the line and the plot edge. If there is none, the ring stands alone. No note if the peak is less than 12 s old.
- **Excess.** The area between the limit and the line. Amber above warning and red above critical for the excursion still running, all of it with one `ink` edge of 1.25 px, because the series may be amber or red too. The series color at 75 % for earlier ones, without an edge.

### Honest lines

Whole-number sources, sampled twice a second, draw stairs the machine never made. Draw them in two steps.

1. **Undo the rounding.** Where two runs of equal readings differ by one step, the line crosses at the halfway point between them. A larger change is a real jump and stays one. The line never leaves a reading by more than half a step.
2. **One point per 2 px.** The point is the mean of its slice of time. An envelope in the series color at 35 % shows the lowest and highest raw reading in that slice, so no spike is lost. Slices start at fixed times, so a moving line does not shimmer.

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
- **Gauge.** A 240 degree arc, 15 % of the radius thick, `plot` ground and `band` in range. The fill is 44 % of the arc's thickness, in the series color, or in the state color with an `ink` edge. The pointer touches the inside of the arc and a 2.5 px `ink` line crosses the arc there, so the reading ends on the scale. The value and unit are in the centre. Numbers stand outside. *Smaller:* under 240 px of plot the limits move below as text. Under 100 px high it is a half arc with the value inside and no numbers.
- **Level.** The value above a horizontal scale of 10 to 72 px. Same ground, band, fill and pointer as the gauge. Limits are ticks with numbers below, and names from 380 px, and without limits the half where it has room. Several are one row each: name, scale, value, or the scale below the other two where it would be under 96 px long. *Smaller:* in a low, wide panel the value moves to the header. Under 44 px of plot the numbers go.
- **Line.** 2.25 px, in its series color, round joins. *Smaller:* the peak note goes, then the axis text, then only the line, band, limits and pointer stay.
- **Area.** The line plus a wash of its color at 30 % down to zero. The scale always starts at zero. *Smaller:* as line.
- **Columns.** In the series color. Each is the mean of a slice of 2, 5, 10, 15, 20, 30 or 60 s that starts on the clock, so a closed column never changes. The slot is at least 11 px, 6 when small, with 2 px between columns. A slice that read zero is 1 px high, so it is not taken for one without data. The slice still filling is hollow. The part above a limit is split off and colored like excess. *Smaller:* wider slices.
- **Stacked area.** Each part in its series color, as "Series colors" says, 2 px of ground between parts, names inside at the left. What the limits judge, the sum of the lower parts or else the bottom part, has a line on its top edge and gives the header its value. The line of a sum is `ink`, that of a part has the part's color. What is left is empty scale. *Smaller:* names go.
- **Heatmap.** One row per core, one column per slice of time, 1 px between cells, five steps of the series color with a key. Higher is darker by day and lighter by night. The header shows the busiest, and the subtitle says so. *Smaller:* under 4 px a row or 180 px wide it becomes one cell per core for now.
- **Table.** One row per series: name, now, average, peak. Numbers right-aligned and tabular, "now" bold at 20 px. Rows are 28 px, 40 when large, with 1 px rules. *Smaller:* average and peak go, then the note of what a value is out of, then the head and the rules, at 19 px a row or up to 28 where there is height. Where a name still does not fit, it goes over its value, in two lines if it needs them. A name is never cut. Rows that do not fit are scrolled to, and none is cut in half. Events, logs and loaded models are lists in the same style. Their entries are history, so they have no color. In a list only the name of a model may end in dots, with all of it on hover. Under 420 px wide an event has its detail below it, and under 240 a loaded model its size, beside its id. Each column of figures has room for "Not reported" and "No reading". An engine that does not answer says "Health check failed", and below its facts what it failed on. A log shows whole lines only.

### The engine card

The Engine panel says which model runs, and on what. The model comes first: its provider's picture at the left, its official name as the headline, and below it the words "Model ID" with the id a request has to name, as it is served. A click selects that id. Where both are the same text it stands once.

- **Provider pictures** are square, with the 3 px radius of a panel, as high as the lines beside them: 44 px or 56, and 32 in a panel under 240 wide. They keep their own colors, red and orange ones too: a state is told by a plate, words or a state icon, never by a logo. They are on white in both themes, because many are dark lines on nothing. The engine's own icon stands in for one that is unknown or fails to load, so there is always one. Beside the engine's name it has 16 px. The same rules hold for the small ones in lists and before a source.
- **At least 560 wide**, as in the Standard layout, whatever its height: the picture and the names have the left third, which ends where the panels below it have an edge. The facts share the rest as columns of one width, with a 1 px rule before each: status, provider, engine, how it runs, device, and what is known of the weights. Facts that do not fit are scrolled to. In a higher panel this row stands in the middle, or at the top above a list of models.
- **A narrower panel:** the status is a third line under the id, and the facts are below. Where they have no room, as on a phone, the provider's name follows the status. Under 200 px wide the picture is above the name.
- **The name** has the largest size that keeps it in one line: 24 px beside the facts and with no list below, then 18, then 14. After that it takes two lines where there is height for them, or ends in dots with all of it on hover. The id does the same. In a panel of one row that is not wide, the id is on hover only, if that row is under 96 px high.
- **Without a model** the headline says so: "No model loaded", or "Model name unavailable" where the engine refuses to tell.
- **An engine that loads models on demand** and holds one is shown as any engine with one. With several, the headline has the first and how many more, under the engine's icon, and each row of the list has its picture, official name and id. Its facts stay in one place whether it holds none or several.

### The expert map

Expert activity shows how much a mixture-of-experts model uses its experts, as a honeycomb. It is the one chart that is there to be watched, and not to be read.

- **Cells.** Hexagons with a point at the top, in the engine's order, 2 px apart, and closer where they are small. The number of columns is the one that makes them largest. All of them always show, so an idle engine is an even, quiet map.
- **Color.** The one of the experts in the Experts panel. A resting cell is a faint tint of it, a warm one the color itself, and the hottest is the last step of a heatmap: darker by day, lighter by night. Never amber or red.
- **Heat** is against the rest of the map: the usual rate, its 30th percentile, is cold, and the 97th is as hot as it gets. Lookups of the last seconds leave a tint, up to a quarter of the way.
- **Words.** "Each cell 17 or 18 experts", or "Experts shown 640 of 10,240" for a sample, then the lookups a second and the total. They stand above the map, and beside it in a panel under 240 px high. *Smaller:* the last ones go first, then all of them. The text name of the map says it whole, with the busiest cell.

### Several series

- **Which ones.** All of a panel's series, until the operator picks. Where some are parts of another, as memory in use is made of GPU, CPU and cache, only the stacked area and the table show them all. Every other form shows the sum alone, and ticking a part adds it. The settings tick what is drawn.
- **Up to 3, same unit, no limits:** overlay them. Each in its own color, the first at 2.25 px, the others at 1.75 px. Write each name at its line's end. If names collide, move them apart and join each to its line with a thin leader. The header keeps a line key, name and value for each, side by side. *Smaller:* where they do not fit at 16 px, each has a row of 19 px under the title, and the names at the line ends go. The scale moves to the left.
- **More than 3, different units, or a series with limits:** small multiples. One row each with its name, value and own scale from zero. All rows share one clock at the bottom, and its gridlines run through every row. A plate keeps 4 px from the name over it.
- **Never two y-axes.** A row's scale loses its numbers before its name is cut. Show the names and values as a list with no plot under 200 px wide, where a row of small multiples would be under 28 px high or its plot under 60 px wide, and where the header cannot hold every figure, or its rows leave a plot under 64 px high.
- **Totals.** A count without a history or a full scale has no place in a trend, a gauge or a level. It stands in one 28 px line under it, 12 px name and 14 px bold value. Memory shows its swap and memory pressure in the same line. The line goes under 200 px of panel height, but in Memory only where the plot would have no height left. One that does not fit is left out, and on hover.

### Reading line

Moving over a time chart puts a 1 px `ink` line at that time on every time chart, with a dot on each reading. The hovered chart's tag shows the time and the value. The others show the value. Tags are `ink` with `panel` text at the top of the plot, right of the line, or left if it does not fit. Header values keep showing now. Peak notes hide while the line is up. Keyboard: a focused chart moves the line with Left and Right, changes the row of small multiples with Up and Down, and clears the line with Escape. Touch: press and drag sideways.

### Missing data

The panel keeps its slot, title and subtitle. A bold state name goes at the top of the body, then one sentence with the reason and the remedy. A small panel keeps the state name only.

One series without a value, in a panel that has others, says so where its value would be. "Not reported" has no plot and no scale. Memory pressure says "Unavailable" instead, on a kernel without it. A reading to come keeps both, empty: "No reading yet" until a request of the engine has counted, "No reading now" after, and "No reading" where that is all the room there is. A count that is only shown above zero, swapped or preempted requests, leaves its place empty until then. The name and these words are never cut in a panel of 2 by 2 cells or larger on a 1280 x 800 screen.

- **No reading yet**, or **No reading now** of an engine that has counted requests: "Figures appear with the next request." During warmup: "The dashboard leaves out warmup requests. Figures appear after them." Never that there were no requests, because the dashboard does not count all of them. Totals above zero stay.
- **Not reported:** "infernix on port 8001 does not report prefix cache."
- **No engine:** "No inference engine is running on this host. This panel fills when one starts."
- **Engine not found:** "No engine at 127.0.0.1:8002. Pick another source in the panel settings."
- **Metrics off:** "Relaunch it with `--metrics`." Name the flag.
- **Key needed:** the engine refused the dashboard. Name the key to set.
- **Warming up:** words until the first reading. After it, the line starts where the data starts.
- **Connection lost:** the header says so on a `crit` plate, with the time of the last values. All state color leaves the panels and series go to `ink-2`, because nothing is known about now. Figures go to `ink-2` at 400.

### Controls

32 px high, 1 px `edge` border, 3 px radius, 14 px text. The same states everywhere:

| State | Button, select, input, option | Primary or chosen |
|---|---|---|
| Default | `panel`, or `band` for a text input | `select` with `on-select` |
| Hover | `hover`. A text input stays `band` and gets an `ink` border | `select`, 30 % toward `ink-2` |
| Focus | 2 px `ink` ring, 2 px away | the same ring |
| Active | `press` | `select`, 60 % toward `ink-2` |
| Disabled | 45 % opacity, `not-allowed` cursor | the same |

An accent closer to amber or red than 15, by the measure of the notes on a color, fills nothing in that theme, or the current tab would look like an alarm beside it. What is primary or chosen is then on `panel` with `ink` text and a 2 px edge in the accent, and has the hover and active grounds of any button.

- **Quiet button:** no border or ground until hover. For icon buttons and Remove panel.
- **Tabs:** `ink-2` text on the page. Current is `select` with bold `on-select`. Active is `band`.
- **Segmented control:** one border, 1 px dividers, chosen part in `select`.
- **Menu:** 32 px rows, a check on the chosen row, unavailable rows disabled with the reason in the row.
- **Removing** is a quiet button with a trash icon and clear words, with Undo after it. It is not red.

### Edit mode

The header becomes the edit bar: the page name, "Charts are paused at 12:11:52", the live alarms, Add panel, Discard and Save layout. Only Save layout is primary. Every panel gets a 1 px `edge` outline and a grab cursor. The selected panel gets a 2 px `ink` outline and 11 px square handles on its corners.

A panel in edit mode has a settings button and a remove button in its header. Under 240 px wide it has the settings button alone. The figure shrinks to make room, or goes until editing ends, and nothing below the header moves.

**On a phone** a panel moves up and down the column. The header has two buttons more, an arrow up and an arrow down, before the other two. All are 44 px, fill the panel's top right corner and show a ground of 30 px when pressed. An arrow that leads nowhere is at 45 % and keeps the focus. Under 410 px wide, as on most phones, the remove button goes and the value keeps its place. The settings have Remove panel too. The bar says "Hold a header to move it. Resize on a wider screen."

- **Holding** a header for 300 ms picks the panel up. A finger that moves before that scrolls the page. The held panel gets the 2 px `ink` outline of a selected one, stays under the finger and is drawn over the others. It has no shadow, no tilt and no other size.
- **The panels it passes** make room at once, so the gap shows where it will land. Near the upper or lower edge of the view the page scrolls, faster the closer the finger is.
- **Letting go** drops it there. A second finger, a call or Escape puts it back.
- **An arrow** moves the panel one place and the page scrolls with it, so the arrow stays under the thumb for the next press. Near the top and the end the page cannot scroll that far, and another panel comes under the thumb. More taps then do nothing until the thumb has rested for half a second.

Panel settings open beside the selected panel, never over it, 344 px wide. In order: title, chart type as icon tiles in rows of 4, the series shown with the color of each, short token totals, time window, source, then Remove panel and Done. On a phone that last row stays in view while the rest scrolls. A control that would change nothing is not shown. A choice shows in the panel at once.

**Shorten token totals** is a box to check, like a series, and only a panel that shows a total has it. The line under it gives the example, "4.6M instead of 4,598,242." While the box is not checked and the panel cannot hold a full total, the line says so: "Too small for the full number. Enlarge the panel."

### Picking colors

The page is the preview. Every pick shows on it at once, so nothing that picks colors may cover it.

- **The whole dashboard.** The palette button in the header opens Colors, 344 px wide, at the right edge under the header. On a phone it has the lower 55 % of the screen, and the page scrolls above it. In order: the presets as tiles in two columns, "Custom" beside them once there are own colors, the Catppuccin ones as rows under that name, the background, the accent, the eight series colors, then Reset to Classic, Discard and Save colors. The buttons and the words above them stay in view while the rest scrolls. A draft with colors the operator made goes only after a question in the place of Discard, however it is left. Reset to Classic leaves the colors of single series.
- **One series.** Its swatch stands at the end of its row in the panel settings, and in a row "Color" where the panel has one series. The editor opens below the row. It always says where the color holds: "Only in this panel.", "On every Latency panel." or "From the preset."
- **A swatch** is 28 px, 44 on a phone. The chosen one has a 2 px `ink` frame, so it is not told by its color alone.
- **A hex field** keeps what was typed. While that is no color, the last good one stays in use, and "Write a color as #RRGGBB." stands below it once the field is left.
- **Notes** say in words what was done to a color to keep it readable, and what it may be taken for. There are two at the most: that it was darkened or lightened, then the alarm color it is closest to, then the series it is hard to tell from. Only a color the operator made is held against the alarms, never one of the eight. Nothing is refused.

### Motion

Motion only shows a change, and a chart never jumps.

- **Time** scrolls evenly in every frame, or 25 times a second where that is at most an eighth of a pixel, for lines, columns, heatmap cells, clock marks, the peak note and the reading line alike. All charts of a page move by one clock. It runs a little behind the newest sample, so what is new comes in at the right edge as it stays. A line with several readings to a point ends up to 5 px of time earlier still, until its last point is final.
- **What stands at the end of a line** stays on it in every frame: its pointer, its name, and the top of the column that still fills. Each takes its place from the points of the line and from the clock that scrolls it, never from a time of its own.
- **The pointer and the fill of a gauge or a level, and the names on parts,** travel at one speed until the next sample is due, so they do not rest while the value keeps changing. The mark arrives about one sample after its figure, which already shows the new value, and so does the alarm. At one sample a second that reads as a needle that follows. From 2 s on it would look wrong, so no mark travels longer than that.
- **Another scale** takes a plot 500 ms at one speed.
- **A mark turns round where it is,** and never goes past its value. When a sample is late it waits at the last one, and it does not jump for one that is early.
- **The browser moves the marks.** It is told the way once a sample, and no script runs in between. A change to the shape of a mark would have it painted in every frame, so marks are only shifted, turned and scaled.
- **At once:** numbers, the color of a state, and the place of anything in a box of a new size. Values never count up, because the numbers between were never measured.
- **Colors and controls:** ground and border colors change over 150 ms, a state plate and the ground of a cell over 200 ms. A cell's text takes its color at once, or it would fade through that ground. Menus and popovers open in 150 ms. A panel that moves in edit mode takes 200 ms, and so do the ones that make room for it. The one in the operator's hand follows without delay. All use ease-out.

**One exception: the expert map.** It runs a script about 30 times a second on a 60 Hz screen, and its cells light up and fade. The operator asked for a panel that shows the experts at work, and which cells are in use changes many times between two samples. Its sparks are not decoration: they come at random as often as lookups were counted, up to 70 a second on the whole map. A cell heats up fast, two thirds of the way in 0.25 s, and cools down slowly, as far in 1.4 s. Now and then a hot cell sends out a faint ring for 0.9 s. With reduced motion there are no sparks and no rings, and the map changes once per sample. There is no halo around a cell. The script stops when all has cooled down, while the page is edited, in a hidden tab and without a connection. No other panel may take this as its example.

Lines never animate in, and nothing moves on page load. While a page is edited its charts hold still. With `prefers-reduced-motion`, a chart moves on once a sample, marks are in their new place with it, and there are no transitions.

### Accessibility

- Text has at least 4.5:1 against its real ground. Lines, fills with meaning and control borders have at least 3:1.
- Three things are below 3:1 on purpose. Amber by day has a dark edge, a word and an icon. Low heatmap steps have a key and a table. A critical header on a panel of Frappé, 2.5:1, or Macchiato, 2.96:1, has its words and its icon in white.
- Color is never the only sign of which series is which. Its name is at its line, on its part or beside its key.
- Every chart has a text name with the metric, window and current value. Table is offered for every numeric panel. The expert map has none, and its text name has the busiest cell.
- Alarms are a live region. Announce a change of state, not each value. "No limit exceeded" is announced and not shown.
- Nothing needs a drag on a phone: the arrows of a panel do the same. Its new place is announced, as "Latency is now 3 of 10."
- A thin mark is never the hover target. The whole plot is.

## Do's and Don'ts

### Do:
- **Do** ask "is it out of limits now?" before using amber or red. If not, it is another color.
- **Do** check an idle page in Day and in Night. Every plot must show its color, and nothing may look like trouble.
- **Do** drop detail in the order given when a box is small. Never shrink text below 12 px.
- **Do** check both themes. A token needs a value in each.

### Don't:
- **Don't** draw a "usual" range, a trend arrow or a green "healthy" mark. The status dot is the only one, because it stands for the whole page.
- **Don't** color by engine, GPU, page or rank. Logos have their own colors, see "The engine card".
- **Don't** give a series with limits a warm color. Don't make the accent warm.
- **Don't** use a legend box where a name fits on the line.
- **Don't** put a panel inside a panel, or a colored stripe on a panel's edge.
- **Don't** hide the value behind hover, and don't blink, pulse, glow or count up. The expert map alone may spark, see "Motion".
