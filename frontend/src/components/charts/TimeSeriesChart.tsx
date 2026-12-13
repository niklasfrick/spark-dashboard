import React from 'react'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
} from 'recharts'
import { usePlotArea, useXAxisDomain, useXAxisScale } from 'recharts'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import { useNewestSampleTime } from '@/hooks/useMetricsStore'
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
  /** The panel's time window: how much history the time axis spans. */
  window: TimeWindow
  /** Extra classes applied to the outer wrapper (e.g. grid column placement). */
  className?: string
}

/** A time-axis label: minutes when the ticks fall on whole minutes. */
function formatTick(timestamp: number, stepMs: number): string {
  return new Date(timestamp).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: stepMs % 60_000 === 0 ? undefined : '2-digit',
    hour12: false,
  })
}

/** Tick spacings on the time axis, finest first. */
const TICK_STEPS_MS = [30, 60, 120, 180, 300, 600].map((seconds) => seconds * 1000)
/** The least room one time label gets on the axis. */
const MIN_TICK_GAP_PX = 64

/**
 * The time-axis labels, at whole multiples of the finest step that leaves each
 * label room. Ticks fall on wall-clock times rather than on the axis ends, so a
 * label rides along with the line it marks and never changes its text.
 */
function TimeTicks({ stepFor }: { stepFor: (plotWidth: number) => number }) {
  const plot = usePlotArea()
  const scale = useXAxisScale()
  const domain = useXAxisDomain()
  if (!plot || !scale || !domain) return null
  const [lo, hi] = domain as [number, number]
  const step = stepFor(plot.width)
  const ticks: number[] = []
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t)

  return (
    <g className="recharts-cartesian-axis-ticks">
      {ticks.map((t) => (
        <g key={t} className="recharts-layer recharts-cartesian-axis-tick">
          <text
            x={scale(t)}
            y={plot.y + plot.height + 8}
            dy="0.71em"
            textAnchor="middle"
            fontSize={11}
            fill={NVIDIA_THEME.chartAxis}
            className="recharts-text recharts-cartesian-axis-tick-value"
          >
            {formatTick(t, step)}
          </text>
        </g>
      ))}
    </g>
  )
}

/**
 * Merge multiple series into a single array keyed by timestamp.
 * Each entry has `timestamp` plus one field per series index: `s0`, `s1`, ...
 * Series of one chart are sampled from the same snapshots, so their
 * timestamps line up; a series missing a sample leaves its key out of that row.
 */
function mergeSeries(
  seriesList: ChartSeries[],
): Array<Record<string, number>> {
  const map = new Map<number, Record<string, number>>()
  for (let si = 0; si < seriesList.length; si++) {
    for (const pt of seriesList[si].data) {
      let row = map.get(pt.timestamp)
      if (!row) {
        row = { timestamp: pt.timestamp }
        map.set(pt.timestamp, row)
      }
      row[`s${si}`] = pt.value
    }
  }

  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp)
}

export const TimeSeriesChart = React.memo(function TimeSeriesChart({
  data,
  series,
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
  const newestSampleTime = useNewestSampleTime()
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
  // The time axis spans the panel's window and ends at the newest sample on
  // the page, not this chart's own: a series that stopped gaining data slides
  // out of view, and `allowDataOverflow` keeps its old points from stretching
  // the axis back to them. Without a store (a chart rendered on its own) the
  // chart's own newest sample is the end.
  const windowMs = TIME_WINDOW_SECONDS[window] * 1000
  const axisEnd = newestSampleTime ?? chartData.at(-1)?.timestamp
  const xDomain: [number, number] | undefined =
    axisEnd === undefined ? undefined : [axisEnd - windowMs, axisEnd]
  const stepFor = (plotWidth: number) =>
    TICK_STEPS_MS.find((step) => (step / windowMs) * plotWidth >= MIN_TICK_GAP_PX) ??
    TICK_STEPS_MS[TICK_STEPS_MS.length - 1]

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
            allowDataOverflow
            // Drawn by TimeTicks instead, on wall-clock times.
            tick={false}
            tickLine={false}
            axisLine={false}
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
          {lineKeys.map(({ key, color: c, axis }) => (
            <Line
              key={key}
              yAxisId={axis}
              type="linear"
              dataKey={key}
              stroke={c}
              strokeWidth={1.5}
              dot={false}
              isAnimationActive={false}
              connectNulls
            />
          ))}
          <TimeTicks stepFor={stepFor} />
        </LineChart>
      </ChartContainer>
    </div>
  )
})
