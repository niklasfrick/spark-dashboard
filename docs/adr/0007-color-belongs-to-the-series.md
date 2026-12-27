# Color belongs to the series, and the operator may change it

**Status:** accepted (2026-12)

The redesign drew everything in grays and kept color for alarms. Its operator
found it cold, and asked for more color and for a choice of it.

**A series has a color because of what it measures.** Each series in
`frontend/src/lib/dashboard/descriptions.ts` names one of eight slots. A **color
preset** fills the slots, for Day and for Night, together with the grounds and an
accent. So Queue on the Latency panel has one color in every form, on every page,
whichever other series are shown.

**The operator may change any of it.** For the whole dashboard they choose the
preset, the ground, the accent and each of the eight. For one series there are
three levels, and the most specific wins: the panel's own color, the color of that
series everywhere, the slot.

## The rules

- **A choice is stored as it was picked, once.** A color picked by day may be
  unreadable by night, so what is drawn is worked out for the theme on screen: the
  hue stays, and the lightness moves no further than a contrast of 3:1 takes. The
  settings say so when it moves. Storing the result would lose the choice, and
  would fix it to grounds that can change under it.
- **Alarm colors are not a choice.** Amber and red are the one fixed meaning on the
  page. An operator can still give a series a color like them, since nothing is
  refused. That is safe because an alarm never relies on its color: it fills a plate
  or a header, and has an icon, words and an entry in the page header, and no series
  ever has one of those.
- **A series with limits starts far from amber and red**, because its chart can show
  an alarm beside its own line. Any other slot may be warm.
- **What a preset promises is a test.** `presets.test.ts` checks the shipped tables
  for contrast, for the distance of colors that share a plot, also to a dichromat,
  and for the distance to the alarms. All eight cannot be told apart by everyone, so
  every line also has its name.

## Where the choice is kept

In the dashboard configuration, as `colors` on the document and on a panel, since
schema version 4. It is part of what everyone on the instance sees
([ADR-0003](./0003-instance-scoped-last-write-wins-configuration.md)). Day or Night
stays with the browser, because it is about the room the screen is in.

The preset ids and the slot numbers are persisted, like form names and series ids
([ADR-0006](./0006-panels-are-drawn-from-a-description.md)). The same rule holds for
them: a new one raises the schema version.

The browser keeps a copy of the resolved tokens, and `index.html` puts them on the
page before the first paint. ADR-0003 rules out a copy of the configuration in the
browser, as a second source of truth. This is none: it is only ever written from the
stored document, it is replaced as soon as that has loaded, and it holds nothing that
could be saved back.

## Considered options

- **Color by page.** A series would change its color from one tab to the next, and
  the frame of the page with it.
- **Color by GPU or engine.** The panel's subtitle names the source. As a second
  meaning of color it would collide with the series in every panel that shows
  several.
- **One color per series, with no exception for a panel.** Simpler to explain, and
  the first design. An operator who wants one panel to stand out could not have it.
- **A free choice of alarm colors.** A colleague at the same dashboard has to know
  what red means without asking who set it.
- **Refusing an unreadable color.** The operator would have to find the nearest one
  that passes by trial. The dashboard can do that.

## Consequences

- **A series added to a description does not compile without a slot.**
- **The values are in one file**, `frontend/src/lib/color/presets.json`. `npm run
  colors` copies the default's to the stylesheet and to `index.html`, which have
  them before any script runs. A test fails when they are out of step.
- **Moving a series to another slot recolors it** on every dashboard whose operator
  did not choose its color.
