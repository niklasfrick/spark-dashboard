# Panels are drawn from a description, in a form the operator may choose

**Status:** accepted (2026-12)

Each numeric panel type had a component of its own, which decided what the panel
showed and how it drew it. The operator could not have GPU power as a line, and a
new way to draw a value meant a change in about twenty files.

**Each numeric panel type now has one entry in
`frontend/src/lib/dashboard/descriptions.ts`.** The entry lists the type's series
and what is known about each before any data arrives: its label, unit, full scale,
limits and history. It also names the form recommended for the type. One
component, `DescribedPanel`, reads the series off a GPU, the host or an engine and
draws them in a form.

**An operator may choose the form and the series of a panel.** Both are optional
fields on the panel, `form` and `series`. A panel without a `form` is drawn in the
recommended one. A third, `shortenTotals`, has its totals of tokens always written
short, `4.6M`. Without it they are in full, `4,598,242`, wherever the panel can hold
that.

Six types keep a component of their own, because they show no plain numbers:
Engine, All engines, GPU events, Expert activity, Inference requests and Logs. They
offer no form.

## The rules

- **The data decides which forms are offered.** A gauge or a level needs a full
  scale. A line, an area or columns need a history. A stack needs parts of one
  whole. A heatmap or cells need many members of one kind. A table is offered for
  every numeric type. One function applies this, `offeredForms`. The settings, the
  schema reader and the renderer all use it, so a form that nothing can fill is
  neither listed, stored nor drawn.
- **The box decides whether a form is drawn.** A form that does not fit gives way
  to a denser one with the same values, and at the end to a figure, a table or
  cells. The recommended form and a chosen one follow the same rules. The stored
  choice stays. The settings say why the panel shows another form and what brings
  the choice back.
- **No plot has two y-axes.** Up to three series with one unit and no limits share
  a plot. Any others get a row each, with their own scales and one clock.
- **Only a live figure has limits, and so a state.** A retained figure
  ([ADR-0005](./0005-cumulative-figures-are-retained-per-model.md)) covers weeks.
  One bad hour would keep its panel red long after the cause is gone, until
  someone resets it. So preemptions, a total, have no limit, and requests swapped
  out now do. SLO goodput has targets, which are marks without a state.
- **SLO goodput has no trend.** Its figure is computed again whenever the operator
  moves an objective. A history sampled as the data arrives would mix figures from
  different objectives in one line.

## Form names and series ids are persisted

They are in every saved document, so renaming or removing one needs a migration.
Adding one also raises `DASHBOARD_SCHEMA_VERSION`, with a migration that changes
nothing. An older build would read a new name as one the type does not offer, drop
it, and lose it at the next save. The higher version makes that build leave the
document alone and show the preset with a banner instead.

Version 5 added `shortenTotals` by the same rule. An older build would drop it, and
nothing else in the document says that an operator wanted short totals.

Version 6 added the series `swap` and `pressure` of the Memory panel.

## Considered options

- **A metric catalog, with panels as free queries.** Every metric would be in one
  list, and a panel would hold any of them. This is the most flexible design. We
  rejected it for these reasons:
  - A panel type would no longer say what a panel is, and its persisted id would
    need a migration that rewrites every document.
  - One panel could mix a GPU and an engine metric. Following, pinning, rotation
    and all models would each need a rule for that.
  - "Not reported", "metrics off" and "metrics refused"
    ([ADR-0004](./0004-engines-declare-what-they-report.md)) are answers for a
    whole panel. A free list of metrics has no such answer.
  - The need was a chart type per panel. Nobody asked to combine metrics.
- **A component per type over shared chart parts.** Every new form would still
  change every component. The settings and the schema reader could not know what a
  type offers without a second list, which could disagree with the components.
- **A second y-axis for series with different units**, as the Latency and Requests
  charts had. Where two lines cross then depends on the two scales and not on the
  data, and a reader has to work out which line belongs to which axis.
- **A y-scale option, to fit the data or for a logarithm.** It would apply to a
  line alone, since every other form needs to start at zero or has a fixed scale.
  The usual reason to want it is that one series flattens another, and rows solve
  that.
- **A latency statistic per panel.** A p95 beside a mean, in two panels that look
  alike, hides a tail problem. The statistic stays one setting per browser.

## Consequences

- **A new metric on an existing panel is one entry in the description**, plus a
  history series if it has a trend. Its forms, settings, table row and alarm
  follow from that.
- **A new panel type does not compile until it is described or marked `bespoke`.**
- **A new form is one component, a rule in `offeredForms` and a rule for when it
  fits**, and it applies to every type whose data fills it.
- **The look of every form is one decision.** `DESIGN.md` records it.
- **A type cannot have a layout of its own.** One that needs it is `bespoke` and
  loses the choice of forms.
