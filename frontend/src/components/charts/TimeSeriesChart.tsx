// TimeSeriesChart draws one or more metric series as a recharts line chart
// on a time axis that spans the panel's window, cut into 60 wall-clock
// buckets, one point per closed bucket at the bucket's end. Each line then
// ends at its newest raw sample, and the axis ends at the newest sample, so
// the right edge always shows the latest reading. SlideDriver drifts the plot
// left at a constant speed between updates.
//
// The points come from projectSlots: raw samples partitioned into
// wall-clock buckets (floor(ts / bucketMs)), each reduced by an upward-
// biased accumulator, empty buckets carried forward, leading gaps back-
// filled. Closed buckets are constants; a new sample inside the open bucket
// changes only the tip. It is a pure projection over what
// getChartData returns — it stores nothing, because the ring buffer in
// metricsHistoryStore is the single history.
//
// It deliberately does not position bars: inferenceTimeline's timelineAxis
// answers the same-sounding question for bars and differs on purpose — bars
// sit at percentages of an axis and carry no fixed command count.
//
// Do not "fix" these back:
// - anchoring slots to the newest timestamp: every slot then re-picks on
//   every render (the ripple / stair-step bug)
// - subsampling by array index: the frozen-left-edge / jittering-details bug
// - a category x axis (one even step per slot): every bucket rollover then
//   shifts all points one slot in a single frame (the hop)
// - timestamp-keyed merging: mergeSeries aligns the lines of one chart by
//   output slot; keying rows by timestamp splits one slot into several
//   whenever raw instants diverge (only the tips sit at their own instants)
// - easing each update in from a displaced start: it hides the newest
//   sample past the right edge for most of the time until the next one
// - averaging samples: it flattens the spikes these panels exist to show —
//   the accumulator's upward bias is the compromise, not a peak picker
// - "bucket" here means a wall-clock time bin, not a Prometheus histogram
//   bucket (lib/slo.ts and friends)
import React from 'react'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  ReferenceLine,
  ReferenceArea,
  usePlotArea,
} from 'recharts'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import { NVIDIA_THEME } from '@/lib/theme'
import { TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'

interface DataPoint {
  timestamp: number
  value: number
}

export interface ChartSeries {
  data: DataPoint[]
  label: string
  color: string
  /**
   * Axis to plot the series against. Defaults to "left". Set "right" on
   * series with a different magnitude (e.g. ITL ~10ms vs TTFT ~300ms) so
   * each line gets its own y-scale and small variations stay visible.
   */
  axis?: 'left' | 'right'
}

interface TimeSeriesChartProps {
  /** Single-line mode (backward compat) */
  data?: DataPoint[]
  color?: string
  /** Multi-line mode — when provided, `data` and `color` are ignored */
  series?: ChartSeries[]
  events?: Array<{ timestamp: number; type: string; detail: string }>
  requests?: Array<{ start: number; end: number; tps: number; ttft: number }>
  yDomain?: [number, number]
  unit?: string
  title?: string
  /**
   * Explicit tooltip header text. When omitted, the tooltip falls back to
   * Recharts' default behavior (the first series' label).
   */
  tooltipLabel?: string
  /**
   * Hide the tooltip header row entirely. Use when the series labels alone
   * carry enough meaning and a header would just be noise.
   */
  hideTooltipLabel?: boolean
  /**
   * Series label for single-line mode (the tooltip row name). Defaults to
   * `unit`. Multi-line mode uses each series' own `label` instead.
   */
  seriesLabel?: string
  /**
   * The panel's time window. Required, not defaulted: the bucket width
   * projectSlots divides by must be the same window the data was fetched
   * under, and a default would make that divergence silent.
   */
  window: TimeWindow
  /** Extra classes applied to the outer wrapper (e.g. grid column placement). */
  className?: string
}

function formatTime(timestamp: number): string {
  const d = new Date(timestamp)
  return d.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function eventStrokeColor(type: string): string {
  if (type === 'thermal' || type === 'xid') return NVIDIA_THEME.critical
  return NVIDIA_THEME.warning
}

// The window is cut into 60 buckets, all of them visible. Three more are
// projected: the open bucket, which each line's tip stands in for, and two
// beyond the left edge so the line always reaches it.
const VISIBLE_BUCKETS = 60
const CHART_POINTS = VISIBLE_BUCKETS + 3

// Upward-biased exponential smoother: quick to climb, slow to fall.
const ALPHA_UP = 0.5
const ALPHA_DOWN = 0.2

// The CHART_POINTS points a chart draws, as a pure function of (samples,
// bucketMs).
//
// Slot i is the wall-clock bucket `lastBucket - 62 + i`. lastBucket defaults
// to the bucket of the newest sample; mergeSeries passes the newest bucket
// across all of a chart's series so their slots line up. A bucket with
// samples collapses to the accumulator seeded with its first sample; an empty
// bucket between filled ones repeats the previous bucket's value and
// timestamp (flat across a gap); buckets before the first sample back-fill
// the first value. Slots after the series' newest sample stay undefined, so a
// series that stopped ends where it stopped instead of being stretched to the
// right edge with a frozen value.
//
// "bucket" here means a wall-clock time bin, not a Prometheus histogram
// bucket.
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit test
export function projectSlots(
  data: DataPoint[],
  bucketMs: number,
  lastBucket?: number,
): Array<DataPoint | undefined> {
  if (data.length === 0) return []

  // One pass: group samples by the bucket their timestamp names. Order
  // within a bucket is input order (the backend stamps wall clock, monotonic).
  const buckets = new Map<number, DataPoint[]>()
  for (const point of data) {
    const index = Math.floor(point.timestamp / bucketMs)
    const bucket = buckets.get(index)
    if (bucket) bucket.push(point)
    else buckets.set(index, [point])
  }

  const ownLast = Math.floor(data[data.length - 1].timestamp / bucketMs)
  const end = lastBucket ?? ownLast
  const first = data[0]
  const out = new Array<DataPoint | undefined>(CHART_POINTS).fill(undefined)
  let carry: DataPoint | null = null

  for (let i = 0; i < CHART_POINTS; i++) {
    const index = end - (CHART_POINTS - 1) + i
    if (index > ownLast) break
    const samples = buckets.get(index)
    if (samples) {
      // Seeded with the bucket's first sample; upward-biased smoother.
      let acc = samples[0].value
      for (let k = 1; k < samples.length; k++) {
        const alpha = samples[k].value > acc ? ALPHA_UP : ALPHA_DOWN
        acc += alpha * (samples[k].value - acc)
      }
      carry = {
        value: acc,
        // The bucket's newest raw instant; the newest bucket's is where
        // the time axis ends.
        timestamp: samples[samples.length - 1].timestamp,
      }
    } else if (carry === null) {
      // Leading gap: a young series still fills the frame. The timestamp is
      // the bucket's start — deterministic and monotonic with real buckets.
      carry = { value: first.value, timestamp: index * bucketMs }
    }
    // An empty bucket after a filled one keeps `carry`: value and timestamp
    // both repeat, so the line is flat across the gap and the count holds.
    // The same object may alias across consecutive carry slots; downstream
    // only reads, so per-slot copies would be wasted.
    out[i] = carry
  }
  return out
}

// Merge the per-series projected arrays into one table, one row per output
// slot. Every series is projected against the same last bucket (the newest
// across the chart), so slot i names the same wall-clock bucket for all of
// them; timestamp keying would split one slot into several rows whenever raw
// instants diverge. The row timestamp is the newest raw instant across the
// series at that slot, and `x` is the end of the slot's bucket, where the time
// axis places it. A series' own newest bucket is left out of the slot rows:
// its line ends instead at a tip row holding its newest raw sample, at that
// sample's instant, so the open bucket's point never sits past the right edge
// and the edge shows the current reading. A series that stopped early ends at
// its own newest sample, with no key in any later row. Rows are in x order and
// hold the values under the keys `s0`, `s1`, ... — the dataKeys chartConfig
// registers and <Line> reads.
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit test
export function mergeSeries(
  seriesList: ChartSeries[],
  bucketMs: number,
): Array<Record<string, number>> {
  let lastBucket = -Infinity
  for (const s of seriesList) {
    const newest = s.data[s.data.length - 1]
    if (newest) lastBucket = Math.max(lastBucket, Math.floor(newest.timestamp / bucketMs))
  }
  const paddedAll = seriesList.map((s) => projectSlots(s.data, bucketMs, lastBucket))
  const rows: Array<Record<string, number>> = []
  for (let i = 0; i < CHART_POINTS; i++) {
    const row: Record<string, number> = { timestamp: 0 }
    let newest = 0
    let any = false
    for (let si = 0; si < paddedAll.length; si++) {
      const pt = paddedAll[si][i]
      // The series' last slot is its newest bucket, which its tip stands in for.
      if (!pt || !paddedAll[si][i + 1]) continue
      any = true
      if (pt.timestamp > newest) newest = pt.timestamp
      row[`s${si}`] = pt.value
    }
    if (!any) continue
    row.timestamp = newest
    row.x = (lastBucket - (CHART_POINTS - 1) + i + 1) * bucketMs
    rows.push(row)
  }
  const tips = new Map<number, Record<string, number>>()
  seriesList.forEach((s, si) => {
    const tip = s.data.at(-1)
    if (!tip) return
    let row = tips.get(tip.timestamp)
    if (!row) tips.set(tip.timestamp, (row = { timestamp: tip.timestamp, x: tip.timestamp }))
    row[`s${si}`] = tip.value
  })
  return [...rows, ...tips.values()].sort((a, b) => a.x - b.x)
}

// What travels with time: the lines, anything pinned to an instant, and the
// x tick labels. The y axis and the horizontal grid stay put.
const SLIDE_TARGETS =
  '.recharts-line, .recharts-reference-area, .recharts-reference-line, .recharts-xAxis-tick-labels'
// A line's clip rect sits inside the line's own group, so it is pushed back
// by the same distance to stay still on screen.
const SLIDE_CLIPS = '.recharts-line clipPath rect'

// Renders nothing. Each update is laid out with its newest sample on the
// right edge. Until the next one, the plot drifts left by the distance the
// time between updates covers (dt, assumed to repeat), so it moves at one
// speed (plot width / window) and the next layout, dt further along, takes
// over where the drift left it. The drift holds at its end if the next
// update is late. An update that comes early starts from where the drift
// had got to, so nothing jumps, and absorbs the rest by the next update.
function SlideDriver({
  rootRef,
  newest,
  spanMs,
}: {
  rootRef: React.RefObject<HTMLDivElement | null>
  newest: number
  spanMs: number
}) {
  const width = usePlotArea()?.width ?? 0
  const last = React.useRef({ newest: 0, from: 0, to: 0, drift: [] as Animation[] })
  React.useLayoutEffect(() => {
    const prev = last.current
    const dt = newest - prev.newest
    // The drift's offset on screen now; the eased progress is what is shown.
    const progress = prev.drift[0]?.effect?.getComputedTiming().progress
    const reached = prev.drift.length ? prev.from + (prev.to - prev.from) * (progress ?? 1) : null
    for (const animation of prev.drift) animation.cancel()
    const drift: Animation[] = []
    last.current = { newest, from: 0, to: 0, drift }
    const root = rootRef.current
    // A jump longer than a bucket (hidden tab, reconnect) is no cadence to
    // drift by, so it snaps instead.
    if (
      !root || !width || prev.newest === 0 || dt <= 0 || dt > spanMs / VISIBLE_BUCKETS ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    const px = (dt / spanMs) * width
    // This layout sits px left of the last one.
    const from = reached === null ? 0 : reached + px
    last.current = { newest, from, to: -px, drift }
    const run = (selector: string, sign: number) => {
      for (const el of root.querySelectorAll(selector)) {
        const animation = el.animate?.(
          [{ transform: `translateX(${sign * from}px)` }, { transform: `translateX(${-sign * px}px)` }],
          {
            duration: dt,
            fill: 'forwards',
            // Quarter-pixel steps: indistinguishable from linear, but the SVG
            // is repainted a few times per update instead of on every frame.
            // Each step is taken at its start, so the drift has finished when
            // an update comes up to a step early, and the tip is not left
            // past the edge.
            easing: `steps(${Math.max(1, Math.round(Math.abs(from + px) * 4))}, start)`,
          },
        )
        if (animation) drift.push(animation)
      }
    }
    run(SLIDE_TARGETS, 1)
    run(SLIDE_CLIPS, -1)
  }, [newest, spanMs, width, rootRef])
  return null
}

export const TimeSeriesChart = React.memo(function TimeSeriesChart({
  data,
  series,
  events,
  requests,
  color,
  yDomain,
  unit,
  title,
  tooltipLabel,
  hideTooltipLabel = false,
  seriesLabel,
  window,
  className,
}: TimeSeriesChartProps) {
  const isMulti = series && series.length > 0

  // One window, one bucket width: the axis spans exactly the panel's window,
  // cut into VISIBLE_BUCKETS equal buckets.
  const spanMs = TIME_WINDOW_SECONDS[window] * 1000
  const bucketMs = spanMs / VISIBLE_BUCKETS

  // Build chart config and data depending on mode
  let chartData: Array<Record<string, number>>
  let chartConfig: Record<string, { label: string; color: string }>
  let lineKeys: Array<{ key: string; color: string; axis: 'left' | 'right' }>

  if (isMulti) {
    chartData = mergeSeries(series, bucketMs)
    chartConfig = {}
    lineKeys = []
    for (let i = 0; i < series.length; i++) {
      const key = `s${i}`
      chartConfig[key] = { label: series[i].label, color: series[i].color }
      lineKeys.push({ key, color: series[i].color, axis: series[i].axis ?? 'left' })
    }
  } else {
    const lineColor = color ?? NVIDIA_THEME.chartLine
    chartData = mergeSeries([{ data: data ?? [], label: '', color: lineColor }], bucketMs)
    chartConfig = { s0: { label: seriesLabel ?? unit ?? '', color: lineColor } }
    lineKeys = [{ key: 's0', color: lineColor, axis: 'left' }]
  }
  const hasRightAxis = lineKeys.some((l) => l.axis === 'right')

  // The axis ends at the newest sample: the last row is the newest tip.
  const newest = chartData.at(-1)?.timestamp ?? 0
  // Labels on round wall-clock times, travelling with the line.
  const tickMs = spanMs <= 300_000 ? 120_000 : 300_000
  const ticks: number[] = []
  for (let t = Math.ceil((newest - spanMs) / tickMs) * tickMs; newest > 0 && t <= newest; t += tickMs) {
    ticks.push(t)
  }
  const rootRef = React.useRef<HTMLDivElement>(null)
  // Tight y-axis width so the plot area sits close to the card's left
  // edge — keeps chart lines roughly aligned with the title/legend above.
  const Y_AXIS_WIDTH = 32

  const hasHeader = Boolean(title) || isMulti

  return (
    // The chart fills the box it is given and never asks for one of its own —
    // a panel's height is the grid's to decide, and the panel below it is the
    // one that pays for any extra.
    <div ref={rootRef} className={`h-full min-h-0 flex flex-col ${className ?? ''}`}>
      {hasHeader && (
        // Only rendered when it has something in it. Reserving the band
        // unconditionally cost every single-series panel a chart-height's worth
        // of empty space, which is most of them.
        <div className="shrink-0 flex flex-col gap-1 mb-1">
          {title && (
            <h3 className="text-xs font-medium text-zinc-500">{title}</h3>
          )}
          {isMulti && (
            <div className="flex items-center gap-3 flex-wrap">
              {series.map((s, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <span
                    className="inline-block w-2.5 h-[2px] rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="text-[11px] text-zinc-500">{s.label}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <ChartContainer
        config={chartConfig}
        // `aspect-auto` overrides the vendored container's `aspect-video`,
        // which derived the chart's height from its own width: a wide panel
        // grew a chart taller than the panel and had the bottom clipped off,
        // and a narrow one left the room below it empty.
        className="w-full flex-1 min-h-0 aspect-auto"
      >
        <LineChart data={chartData}>
          <SlideDriver rootRef={rootRef} newest={newest} spanMs={spanMs} />
          <CartesianGrid
            stroke={NVIDIA_THEME.chartGrid}
            strokeDasharray="3 3"
            vertical={false}
          />
          <XAxis
            dataKey="x"
            type="number"
            domain={[newest - spanMs, newest]}
            allowDataOverflow
            ticks={ticks}
            interval={0}
            stroke={NVIDIA_THEME.chartAxis}
            fontSize={11}
            tickLine={false}
            axisLine={false}
            tickFormatter={formatTime}
          />
          <YAxis
            yAxisId="left"
            width={Y_AXIS_WIDTH}
            stroke={NVIDIA_THEME.chartAxis}
            fontSize={11}
            tickLine={false}
            axisLine={false}
            domain={yDomain}
          />
          {hasRightAxis && (
            <YAxis
              yAxisId="right"
              width={Y_AXIS_WIDTH}
              orientation="right"
              stroke={NVIDIA_THEME.chartAxis}
              fontSize={11}
              tickLine={false}
              axisLine={false}
            />
          )}
          <ChartTooltip
            content={
              <ChartTooltipContent
                hideLabel={hideTooltipLabel}
                labelFormatter={tooltipLabel ? () => tooltipLabel : undefined}
              />
            }
          />
          {requests?.map((req, i) => (
            <ReferenceArea
              key={`req-${i}`}
              yAxisId="left"
              x1={req.start}
              x2={req.end}
              fill={NVIDIA_THEME.accent}
              fillOpacity={0.15}
            />
          ))}
          {events?.map((evt, i) => (
            <ReferenceLine
              key={`evt-${i}`}
              yAxisId="left"
              x={evt.timestamp}
              stroke={eventStrokeColor(evt.type)}
              strokeDasharray="4 4"
              strokeWidth={2}
              label={{
                value: evt.type.charAt(0).toUpperCase(),
                position: 'top',
                fill: '#fafafa',
                fontSize: 10,
              }}
            />
          ))}
          {lineKeys.map(({ key, color: c, axis }) => (
            <Line
              key={key}
              yAxisId={axis}
              type="monotone"
              dataKey={key}
              stroke={c}
              strokeWidth={1.5}
              dot={false}
              isAnimationActive={false}
              connectNulls
            />
          ))}
        </LineChart>
      </ChartContainer>
    </div>
  )
})
