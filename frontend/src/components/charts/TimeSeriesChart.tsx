import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
} from 'recharts'
import {
  LineDrawShape,
  usePlotArea,
  useXAxisDomain,
  useXAxisScale,
  type LineDrawShapeProps,
} from 'recharts'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import { useLiveMotion } from '@/hooks/useLiveMotion'
import { useChartClock } from '@/hooks/useMetricsStore'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import type { LiveClock } from '@/lib/liveClock'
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
 * label rides along with the line it marks and never changes its text. One
 * step past each end is drawn too, clipped to the plot's width, so a label
 * scrolls in at the right edge and out at the left one.
 */
function TimeTicks({ stepFor }: { stepFor: (plotWidth: number) => number }) {
  const clipId = useId()
  const plot = usePlotArea()
  const scale = useXAxisScale()
  const domain = useXAxisDomain()
  if (!plot || !scale || !domain) return null
  const [lo, hi] = domain as [number, number]
  const step = stepFor(plot.width)
  const ticks: number[] = []
  for (let t = Math.floor(lo / step) * step; t <= hi + step; t += step) ticks.push(t)

  return (
    <g className="recharts-cartesian-axis-ticks">
      <defs>
        <clipPath id={clipId}>
          <rect x={plot.x} y={plot.y} width={plot.width} height={plot.height + 40} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <g className="live-shift">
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
      </g>
    </g>
  )
}

/**
 * A line drawn the default way, but clipped from outside the group that
 * scrolls. Recharts clips the path itself, and a clip on the element that
 * moves would move with it.
 */
function scrollingLine({ clipPath, ...props }: LineDrawShapeProps) {
  return (
    <g clipPath={clipPath}>
      <g className="live-shift">
        <LineDrawShape {...props} />
      </g>
    </g>
  )
}

/**
 * Scrolls the chart between redraws. Recharts draws the lines and labels
 * against the axis the chart last drew with; every animation frame this moves
 * the `.live-shift` groups left by how far the clock's axis end has run on
 * since. The shift is measured against the axis recharts actually drew, so it
 * stays right whichever redraw that was.
 *
 * While the dashboard holds still the shift holds too, and a hidden tab runs
 * no animation frames at all.
 */
function LiveScroll({
  clock,
  windowMs,
  running,
}: {
  clock: LiveClock
  windowMs: number
  running: boolean
}) {
  const plot = usePlotArea()
  const domain = useXAxisDomain()
  const drawnEnd = domain?.[1]
  const plotWidth = plot?.width
  const anchor = useRef<SVGGElement>(null)
  const shiftMs = useRef(0)

  const apply = useCallback(() => {
    const svg = anchor.current?.ownerSVGElement
    if (!svg || typeof drawnEnd !== 'number' || !plotWidth) return
    if (running) {
      const end = clock.axisEnd(performance.now())
      shiftMs.current = end === null ? 0 : Math.max(0, end - drawnEnd)
    }
    // On the few moving groups rather than through a variable on the chart,
    // which would restyle every element in it each frame.
    const transform = `translateX(${(-shiftMs.current * plotWidth) / windowMs}px)`
    for (const group of svg.querySelectorAll<SVGGElement>('.live-shift')) {
      group.style.transform = transform
    }
  }, [clock, drawnEnd, plotWidth, windowMs, running])

  // After every commit, before paint: a redraw puts the groups back on the
  // axis it drew, and may have added new ones.
  useLayoutEffect(() => apply())

  useEffect(() => {
    if (!running) return
    let frame = requestAnimationFrame(function step() {
      apply()
      frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [apply, running])

  // Leaves nothing behind if the chart stops scrolling (reduced motion).
  useLayoutEffect(() => {
    const svg = anchor.current?.ownerSVGElement
    return () => {
      for (const group of svg?.querySelectorAll<SVGGElement>('.live-shift') ?? []) {
        group.style.transform = ''
      }
    }
  }, [])

  return <g ref={anchor} />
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

interface LineKey {
  key: string
  color: string
  axis: 'left' | 'right'
}

/** What the plot draws from the chart's props: rows keyed by timestamp, one
 *  line per key, and the tooltip names. */
function chartModel(
  data: DataPoint[] | undefined,
  series: ChartSeries[] | undefined,
  color: string | undefined,
  label: string,
): {
  chartData: Array<Record<string, number>>
  chartConfig: Record<string, { label: string; color: string }>
  lineKeys: LineKey[]
} {
  if (series && series.length > 0) {
    return {
      chartData: mergeSeries(series),
      chartConfig: Object.fromEntries(
        series.map((s, i) => [`s${i}`, { label: s.label, color: s.color }]),
      ),
      lineKeys: series.map((s, i) => ({ key: `s${i}`, color: s.color, axis: s.axis ?? 'left' })),
    }
  }
  const lineColor = color ?? NVIDIA_THEME.chartLine
  return {
    chartData: (data ?? []).map((d) => ({ timestamp: d.timestamp, value: d.value })),
    chartConfig: { value: { label, color: lineColor } },
    lineKeys: [{ key: 'value', color: lineColor, axis: 'left' }],
  }
}

// Tight y-axis width so the plot area sits close to the card's left
// edge — keeps chart lines roughly aligned with the title/legend above.
const Y_AXIS_WIDTH = 32

/** The recharts plot: grid, axes, tooltip, lines and time labels. Memoized,
 *  so a render that carries no new sample does not redraw it. */
const Plot = React.memo(function Plot({
  chartData,
  lineKeys,
  xDomain,
  yMin,
  yMax,
  windowMs,
  hideTooltipLabel,
  tooltipLabel,
  scrollClock,
  running,
}: {
  chartData: Array<Record<string, number>>
  lineKeys: LineKey[]
  xDomain: [number, number] | undefined
  // Two numbers rather than the caller's array, which is a new one every render.
  yMin: number | undefined
  yMax: number | undefined
  windowMs: number
  hideTooltipLabel: boolean
  tooltipLabel: string | undefined
  scrollClock: LiveClock | null
  running: boolean
}) {
  const hasRightAxis = lineKeys.some((l) => l.axis === 'right')
  const stepFor = (plotWidth: number) =>
    TICK_STEPS_MS.find((step) => (step / windowMs) * plotWidth >= MIN_TICK_GAP_PX) ??
    TICK_STEPS_MS[TICK_STEPS_MS.length - 1]

  return (
    <LineChart data={chartData}>
      <CartesianGrid stroke={NVIDIA_THEME.chartGrid} strokeDasharray="3 3" vertical={false} />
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
        domain={yMin === undefined || yMax === undefined ? undefined : [yMin, yMax]}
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
      {lineKeys.map(({ key, color, axis }) => (
        <Line
          key={key}
          yAxisId={axis}
          type="linear"
          dataKey={key}
          stroke={color}
          strokeWidth={1.5}
          dot={false}
          isAnimationActive={false}
          connectNulls
          shape={scrollingLine}
        />
      ))}
      <TimeTicks stepFor={stepFor} />
      {scrollClock && <LiveScroll clock={scrollClock} windowMs={windowMs} running={running} />}
    </LineChart>
  )
})

/** Chart redraws waiting for an animation frame, oldest first. */
const pendingRedraws = new Set<() => void>()
/** How long one animation frame spends redrawing charts before it leaves the
 *  rest to the next one. */
const REDRAW_BUDGET_MS = 6

function drainRedraws(): void {
  const start = performance.now()
  for (const redraw of pendingRedraws) {
    pendingRedraws.delete(redraw)
    redraw()
    if (performance.now() - start >= REDRAW_BUDGET_MS) break
  }
  if (pendingRedraws.size > 0) requestAnimationFrame(drainRedraws)
}

/**
 * Redraw a chart in an upcoming animation frame. A sample changes every chart
 * on the page at once, and recharts redraws a chart in one synchronous pass of
 * a few milliseconds, so drawing them all together would stall the scroll and
 * the pointer for several frames. Spread over frames, nothing is lost: a
 * sample lands past the right edge and takes a while to scroll into view.
 */
function requestRedraw(redraw: () => void): void {
  if (pendingRedraws.size === 0) requestAnimationFrame(drainRedraws)
  pendingRedraws.add(redraw)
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
  const reducedMotion = usePrefersReducedMotion()
  const { clock, axisEnd } = useChartClock(!reducedMotion)
  const live = useLiveMotion()

  // On a page of charts, each draws a new sample when its turn comes
  // (requestRedraw). A chart rendered on its own draws it at once.
  const onPage = clock !== null
  const latest = useMemo(() => ({ data, series, axisEnd }), [data, series, axisEnd])
  const [drawn, setDrawn] = useState(latest)
  const latestRef = useRef(latest)
  const redraw = useCallback(() => flushSync(() => setDrawn(latestRef.current)), [])
  useEffect(() => {
    latestRef.current = latest
    if (onPage && drawn !== latest) requestRedraw(redraw)
  }, [latest, drawn, onPage, redraw])
  useEffect(() => () => void pendingRedraws.delete(redraw), [redraw])
  const { data: plotData, series: plotSeries, axisEnd: plotAxisEnd } = onPage ? drawn : latest
  const label = seriesLabel ?? unit ?? ''
  const { chartData, chartConfig, lineKeys } = useMemo(
    () => chartModel(plotData, plotSeries, color, label),
    [plotData, plotSeries, color, label],
  )

  // The time axis spans the panel's window and ends at the page's newest
  // sample (see useChartClock), and allowDataOverflow keeps a series' old
  // points from stretching it back to them. Without a store (a chart rendered
  // on its own) the chart's own newest sample ends it, and it does not scroll.
  // With one, it scrolls continuously between samples unless the operator
  // asked for reduced motion, in which case it steps once per sample.
  const windowMs = TIME_WINDOW_SECONDS[window] * 1000
  const end = plotAxisEnd ?? chartData.at(-1)?.timestamp
  const xDomain = useMemo<[number, number] | undefined>(
    () => (end === undefined ? undefined : [end - windowMs, end]),
    [end, windowMs],
  )

  const isMulti = series && series.length > 0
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
        <Plot
          chartData={chartData}
          lineKeys={lineKeys}
          xDomain={xDomain}
          yMin={yDomain?.[0]}
          yMax={yDomain?.[1]}
          windowMs={windowMs}
          hideTooltipLabel={hideTooltipLabel}
          tooltipLabel={tooltipLabel}
          scrollClock={reducedMotion ? null : clock}
          running={live}
        />
      </ChartContainer>
    </div>
  )
})
