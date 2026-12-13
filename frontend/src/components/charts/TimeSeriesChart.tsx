// TimeSeriesChart draws the store's 60 rows as one polyline per series with
// a sliding x-domain: domain = [L − window, L], L the live row's timestamp.
// The right-most vertex (the live accumulator) rides the right edge while
// the closed slots glide left; at a bucket division the store inserts and
// the frame re-anchors with no jump — the two shifts cancel by construction.
//
// It owns pixels only. Bucketing, smoothing, gap handling and back-fill
// are the store's (see metricsHistoryStore's header); this component
// contains no bucket math and must not grow any.
//
// Do not "fix" these back:
// - projecting or re-smoothing the data: it arrives as exactly the points
//   to draw (projectSlots was the old home of that logic — thoughts/01,
//   thoughts/02)
// - an auto x-domain: recharts' derived domain drifts with the data and
//   nice-rounds small shifts; the slide lives or dies with the explicit
//   [L − window, L] one
// - a CSS `d` transition on the path: it lags the live edge behind real
//   time (it was removed with the slide — see index.css history)
// - a variable vertex count: the morph requires a stable command count,
//   and 60 rows in means 60 commands out
// - a transform-based slide: one polyline has one coordinate system; the
//   pinned vertex cannot be un-slid without splitting the line's motion
// - timestamp-keyed merging: rows align by slot index; keying by timestamp
//   splits one slot into several whenever raw instants diverge
// - averaging samples: the accumulator's upward bias is the compromise,
//   not a peak picker
import React from 'react'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  ReferenceLine,
  ReferenceArea,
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
   * The panel's time window: the width its rows were computed under, and
   * the width of the sliding x-domain — the frame always spans exactly one
   * window ending at the live edge.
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
    second: '2-digit',
    hour12: false,
  })
}

function eventStrokeColor(type: string): string {
  if (type === 'thermal' || type === 'xid') return NVIDIA_THEME.critical
  return NVIDIA_THEME.warning
}

// Merge the per-series rows into one table, one row per slot. The store
// stamps every closed slot at its bucket boundary and the live edge at the
// newest ingested instant, so all series of one chart carry identical
// timestamps and rows align by index by construction — timestamp keying
// would be a second alignment rule, and index keying splits nothing. A
// series with no rows at all contributes no key; its line renders empty.
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit test
export function mergeSeries(seriesList: ChartSeries[]): Array<Record<string, number>> {
  const skeleton = seriesList.find((s) => s.data.length > 0)
  if (!skeleton) return []
  const rows: Array<Record<string, number>> = []
  for (let i = 0; i < skeleton.data.length; i++) {
    const row: Record<string, number> = { timestamp: skeleton.data[i].timestamp }
    for (let si = 0; si < seriesList.length; si++) {
      const pt = seriesList[si].data[i]
      if (pt) row[`s${si}`] = pt.value
    }
    rows.push(row)
  }
  return rows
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

  // Build chart config and data depending on mode
  let chartData: Array<Record<string, number>>
  let chartConfig: Record<string, { label: string; color: string }>
  let lineKeys: Array<{ key: string; color: string; axis: 'left' | 'right' }>

  if (isMulti) {
    chartData = mergeSeries(series)
    chartConfig = {}
    lineKeys = []
    for (let i = 0; i < series.length; i++) {
      const key = `s${i}`
      chartConfig[key] = { label: series[i].label, color: series[i].color }
      lineKeys.push({ key, color: series[i].color, axis: series[i].axis ?? 'left' })
    }
  } else {
    const lineColor = color ?? NVIDIA_THEME.chartLine
    chartData = (data ?? []).map((d) => ({ timestamp: d.timestamp, value: d.value }))
    chartConfig = { value: { label: seriesLabel ?? unit ?? '', color: lineColor } }
    lineKeys = [{ key: 'value', color: lineColor, axis: 'left' }]
  }

  // The frame is anchored to the live edge: the domain's right end is the
  // newest row's timestamp, so the line glides left as snapshots arrive and
  // the live vertex rides the right edge. An explicit domain, not recharts'
  // auto-derived one — an auto domain drifts with the data and nice-rounds
  // small shifts, which quantises the per-second creep (research §4.1).
  // Between divisions the store does not move the rows' values, only the
  // live timestamp; the slide is that timestamp walking the axis.
  // The axis must be `type="number"` for this domain to take effect:
  // recharts' XAxis defaults to a category axis, which ignores a numeric
  // domain and spaces rows evenly by index — the slide would silently
  // become a no-op.
  const windowMs = TIME_WINDOW_SECONDS[window] * 1000
  const liveTs = chartData.length > 0 ? chartData[chartData.length - 1].timestamp : undefined
  const xDomain: [number, number] | undefined =
    liveTs !== undefined ? [liveTs - windowMs, liveTs] : undefined

  const hasRightAxis = lineKeys.some((l) => l.axis === 'right')
  // Tight y-axis width so the plot area sits close to the card's left
  // edge — keeps chart lines roughly aligned with the title/legend above.
  const Y_AXIS_WIDTH = 32

  const hasHeader = Boolean(title) || isMulti

  return (
    // The chart fills the box it is given and never asks for one of its own —
    // a panel's height is the grid's to decide, and the panel below it is the
    // one that pays for any extra.
    <div className={`h-full min-h-0 flex flex-col ${className ?? ''}`}>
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
          <CartesianGrid
            stroke={NVIDIA_THEME.chartGrid}
            strokeDasharray="3 3"
            vertical={false}
          />
          <XAxis
            dataKey="timestamp"
            type="number"
            domain={xDomain}
            stroke={NVIDIA_THEME.chartAxis}
            fontSize={11}
            tickLine={false}
            axisLine={false}
            tickFormatter={formatTime}
            minTickGap={60}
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
