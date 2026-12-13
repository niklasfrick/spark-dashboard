import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { CartesianGrid, LineChart, XAxis, YAxis, getNiceTickValues, usePlotArea } from 'recharts'
import { ChartContainer, ChartTooltipContent } from '@/components/ui/chart'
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
   * the first series' label.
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
  /** The panel's time window: the most history the time axis spans. */
  window: TimeWindow
  /** Extra classes applied to the outer wrapper (e.g. grid column placement). */
  className?: string
}

/** The least time the axis spans, so the first few samples after the page
 *  opens are not each stretched across a fifth of the chart. */
const MIN_SPAN_MS = 10_000

/**
 * The stretch of time the axis shows when it ends at `end`: all the history
 * the chart has, so its line fills the plot from the first sample on, until
 * that is the panel's window and the axis scrolls. Never less than
 * `MIN_SPAN_MS`.
 */
function timeDomain(end: number, oldest: number | undefined, windowMs: number): [number, number] {
  const start = Math.min(oldest ?? end, end - MIN_SPAN_MS)
  return [Math.max(end - windowMs, start), end]
}

/** One drawn line: a series and the axis it reads against. */
interface Line {
  key: string
  label: string
  color: string
  axis: 'left' | 'right'
  data: DataPoint[]
}

/** A y-axis: its domain and the values it is labelled at. */
interface YScale {
  lo: number
  hi: number
  ticks: number[]
}

/**
 * The y-axis recharts would give these lines: from zero (or the given domain)
 * out to cover every value, rounded to five nice ticks.
 */
function yScaleOf(lines: Line[], axis: 'left' | 'right', fixed?: [number, number]): YScale {
  let [min, max] = fixed ?? [0, 0]
  for (const line of lines) {
    if (line.axis !== axis) continue
    for (const { value } of line.data) {
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  const ticks = getNiceTickValues([min, max], 5, true)
  return { lo: ticks[0], hi: ticks[ticks.length - 1], ticks }
}

function sameScale(a: YScale | null, b: YScale | null): boolean {
  if (a === b) return true
  if (!a || !b || a.ticks.length !== b.ticks.length) return false
  return a.ticks.every((t, i) => t === b.ticks[i])
}

const TIME_LABEL = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
const TIME_LABEL_SECONDS = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

/** A time-axis label: minutes when the ticks fall on whole minutes. */
function formatTick(timestamp: number, stepMs: number): string {
  return (stepMs % 60_000 === 0 ? TIME_LABEL : TIME_LABEL_SECONDS).format(timestamp)
}

/** Tick spacings on the time axis, finest first. */
const TICK_STEPS_MS = [5, 10, 15, 30, 60, 120, 180, 300, 600].map((seconds) => seconds * 1000)
/** The least room one time label gets on the axis. */
const MIN_TICK_GAP_PX = 64

/** The finest tick spacing that leaves each label room across `spanMs`. */
function tickStep(spanMs: number, plotWidth: number): number {
  return (
    TICK_STEPS_MS.find((step) => (step / spanMs) * plotWidth >= MIN_TICK_GAP_PX) ??
    TICK_STEPS_MS[TICK_STEPS_MS.length - 1]
  )
}

/**
 * The path of one line, in seconds since `origin` across and plot pixels down.
 * It is drawn once per sample; between samples a transform carries it along
 * the time axis, so a vertex keeps its time and its value for as long as it is
 * drawn.
 */
function linePath(data: DataPoint[], origin: number, y: (value: number) => number): string {
  let d = ''
  for (let i = 0; i < data.length; i++) {
    const { timestamp, value } = data[i]
    d += `${i === 0 ? 'M' : 'L'}${((timestamp - origin) / 1000).toFixed(3)},${y(value).toFixed(2)}`
  }
  return d
}

/** The sample time nearest `t` in an ascending series, or undefined if empty. */
function nearest(data: DataPoint[], t: number): DataPoint | undefined {
  let lo = 0
  let hi = data.length - 1
  if (hi < 0) return undefined
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (data[mid].timestamp < t) lo = mid + 1
    else hi = mid
  }
  const before = data[lo - 1]
  return before && t - before.timestamp < data[lo].timestamp - t ? before : data[lo]
}

/** What the plot draws, handed past the memoized recharts frame. */
interface LiveModel {
  lines: Line[]
  left: YScale
  right: YScale | null
  windowMs: number
  /** Where the axis ends as this render sees it. */
  end: number | undefined
  /** The clock the axis scrolls on between samples; null when it steps. */
  clock: LiveClock | null
  running: boolean
  hideTooltipLabel: boolean
  tooltipLabel: string | undefined
}

const LiveModelContext = createContext<LiveModel | null>(null)

interface Hover {
  /** The hovered sample's time. */
  t: number
  /** The pointer, in chart pixels. */
  x: number
  y: number
}

/**
 * The live part of the chart: the lines, the time labels and the hover
 * readout. They are drawn on time, not on pixels: the lines in seconds across,
 * the labels and the hover cursor each at their own time. Every animation
 * frame one transform maps time onto the plot for where the clock has got to,
 * so the chart scrolls and, while the history is still shorter than the
 * window, widens, without drawing anything again.
 */
function LiveLayer() {
  const model = useContext(LiveModelContext)!
  const { lines, left, right, windowMs, end, clock, running } = model
  const plot = usePlotArea()
  const clipId = useId()
  const layer = useRef<SVGGElement>(null)
  const lineGroup = useRef<SVGGElement>(null)
  const anchors = useRef<Array<[SVGGElement, number]>>([])
  /** The axis end last drawn with, and the domain it gave. */
  const shown = useRef<{ end: number; domain: [number, number] } | null>(null)
  const [hover, setHover] = useState<Hover | null>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)

  const origin = lines.reduce<number | undefined>((oldest, { data }) => {
    const first = data[0]?.timestamp
    return first === undefined || (oldest !== undefined && oldest <= first) ? oldest : first
  }, undefined)

  const yOf = useCallback(
    (scale: YScale) => (value: number) =>
      plot ? plot.y + (plot.height * (scale.hi - value)) / (scale.hi - scale.lo) : 0,
    [plot],
  )
  const paths = useMemo(
    () =>
      origin === undefined
        ? []
        : lines.map((line) => ({
            key: line.key,
            color: line.color,
            d: linePath(line.data, origin, yOf(line.axis === 'right' && right ? right : left)),
          })),
    [lines, origin, left, right, yOf],
  )

  const apply = useCallback(
    (axisEnd: number) => {
      if (!plot || !lineGroup.current) return
      const domain = timeDomain(axisEnd, origin, windowMs)
      const pxPerMs = plot.width / (domain[1] - domain[0])
      const x = (t: number) => plot.x + (t - domain[0]) * pxPerMs
      if (origin !== undefined) {
        lineGroup.current.setAttribute('transform', `matrix(${pxPerMs * 1000},0,0,1,${x(origin)},0)`)
      }
      for (const [anchor, t] of anchors.current) anchor.setAttribute('transform', `translate(${x(t)},0)`)
      shown.current = { end: axisEnd, domain }
    },
    [plot, origin, windowMs],
  )

  /** Where the axis ends now: on the clock while the dashboard moves, held
   *  while it does not, and at the newest sample when the chart steps. */
  const currentEnd = useCallback((): number | undefined => {
    if (!clock) return end
    if (running || !shown.current) return clock.axisEnd(performance.now()) ?? end
    return shown.current.end
  }, [clock, running, end])

  // After every commit, before paint: place what this render drew.
  useLayoutEffect(() => {
    anchors.current = [...(layer.current?.querySelectorAll<SVGGElement>('[data-t]') ?? [])].map(
      (anchor) => [anchor, Number(anchor.dataset.t)],
    )
    const axisEnd = currentEnd()
    if (axisEnd !== undefined) apply(axisEnd)
  })

  useEffect(() => {
    if (!clock || !running) return
    let frame = requestAnimationFrame(function step() {
      const axisEnd = clock.axisEnd(performance.now())
      if (axisEnd !== null) apply(axisEnd)
      frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [clock, running, apply])

  // The tooltip is HTML, laid over the chart beside its SVG as recharts' own is.
  useLayoutEffect(() => setHost(layer.current?.ownerSVGElement?.parentElement ?? null), [])

  if (!plot || end === undefined) return <g ref={layer} />

  // The labels for the span this render shows, one step past each end so a
  // label is already there when it scrolls in.
  const [lo, hi] = timeDomain(end, origin, windowMs)
  const step = tickStep(hi - lo, plot.width)
  const ticks: number[] = []
  for (let t = Math.floor(lo / step) * step; t <= hi + step; t += step) ticks.push(t)

  const onPointerMove = (event: React.PointerEvent<SVGRectElement>) => {
    const box = event.currentTarget.ownerSVGElement?.getBoundingClientRect()
    const domain = shown.current?.domain
    if (!box || !domain) return
    const x = event.clientX - box.left
    const y = event.clientY - box.top
    const t = domain[0] + ((x - plot.x) / plot.width) * (domain[1] - domain[0])
    let best: number | undefined
    for (const line of lines) {
      const near = nearest(line.data, t)?.timestamp
      if (near !== undefined && (best === undefined || Math.abs(near - t) < Math.abs(best - t))) best = near
    }
    setHover(best === undefined ? null : { t: best, x, y })
  }

  const hovered = hover
    ? lines.flatMap((line) => {
        const point = nearest(line.data, hover.t)
        return point?.timestamp === hover.t ? [{ line, value: point.value }] : []
      })
    : []

  return (
    <g ref={layer}>
      <g className="recharts-cartesian-axis-ticks">
        <defs>
          <clipPath id={`${clipId}-ticks`}>
            <rect x={plot.x} y={plot.y} width={plot.width} height={plot.height + 40} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId}-ticks)`}>
          {ticks.map((t) => (
            <g key={t} data-t={t} className="recharts-layer recharts-cartesian-axis-tick">
              <text
                x={0}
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
      <defs>
        <clipPath id={`${clipId}-plot`}>
          <rect x={plot.x} y={plot.y - plot.height / 2} width={plot.width} height={plot.height * 2} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId}-plot)`}>
        <g ref={lineGroup} className="live-lines">
          {paths.map(({ key, color, d }) => (
            <path
              key={key}
              className="live-line"
              d={d}
              stroke={color}
              strokeWidth={1.5}
              fill="none"
              // The group stretches time across; the stroke stays 1.5 px.
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </g>
        {hovered.length > 0 && (
          <g data-t={hover!.t}>
            <path
              className="recharts-curve recharts-tooltip-cursor"
              d={`M0,${plot.y}L0,${plot.y + plot.height}`}
              stroke="#ccc"
              fill="none"
            />
            {hovered.map(({ line, value }) => (
              <circle
                key={line.key}
                className="recharts-dot"
                cx={0}
                cy={yOf(line.axis === 'right' && right ? right : left)(value)}
                r={4}
                fill={line.color}
              />
            ))}
          </g>
        )}
      </g>
      <rect
        x={plot.x}
        y={plot.y}
        width={plot.width}
        height={plot.height}
        fill="transparent"
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHover(null)}
      />
      {hovered.length > 0 &&
        host &&
        createPortal(
          <div
            className="live-tooltip"
            style={{
              position: 'absolute',
              pointerEvents: 'none',
              ...(hover!.x < plot.x + plot.width / 2
                ? { left: hover!.x + 10 }
                : { right: host.clientWidth - hover!.x + 10 }),
              ...(hover!.y < plot.y + plot.height / 2
                ? { top: hover!.y + 10 }
                : { bottom: host.clientHeight - hover!.y + 10 }),
            }}
          >
            <ChartTooltipContent
              active
              payload={hovered.map(({ line, value }) => ({
                graphicalItemId: line.key,
                dataKey: line.key,
                name: line.key,
                value,
                color: line.color,
                payload: { timestamp: hover!.t, [line.key]: value },
              }))}
              hideLabel={model.hideTooltipLabel}
              labelFormatter={model.tooltipLabel ? () => model.tooltipLabel : undefined}
            />
          </div>,
          host,
        )}
    </g>
  )
}

// Tight y-axis width so the plot area sits close to the card's left
// edge — keeps chart lines roughly aligned with the title/legend above.
const Y_AXIS_WIDTH = 32

/**
 * The recharts frame: grid and y-axes, and the live layer inside it. Memoized
 * on the y-axes, so a sample that leaves them be redraws the live layer alone.
 */
const Frame = React.memo(
  function Frame({ left, right }: { left: YScale; right: YScale | null }) {
    return (
      <LineChart>
        <CartesianGrid stroke={NVIDIA_THEME.chartGrid} strokeDasharray="3 3" vertical={false} />
        {/* Holds the room under the plot that the time labels sit in. */}
        <XAxis type="number" domain={[0, 1]} tick={false} tickLine={false} axisLine={false} />
        <YAxis
          yAxisId="left"
          width={Y_AXIS_WIDTH}
          stroke={NVIDIA_THEME.chartAxis}
          fontSize={11}
          tickLine={false}
          axisLine={false}
          // Exactly this domain: there are no recharts lines for it to read.
          domain={[left.lo, left.hi]}
          allowDataOverflow
          ticks={left.ticks}
        />
        {right && (
          <YAxis
            yAxisId="right"
            width={Y_AXIS_WIDTH}
            orientation="right"
            stroke={NVIDIA_THEME.chartAxis}
            fontSize={11}
            tickLine={false}
            axisLine={false}
            domain={[right.lo, right.hi]}
            allowDataOverflow
            ticks={right.ticks}
          />
        )}
        <LiveLayer />
      </LineChart>
    )
  },
  (a, b) => sameScale(a.left, b.left) && sameScale(a.right, b.right),
)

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
  const running = useLiveMotion()

  const label = seriesLabel ?? unit ?? ''
  const lines = useMemo<Line[]>(
    () =>
      series && series.length > 0
        ? series.map((s, i) => ({ key: `s${i}`, label: s.label, color: s.color, axis: s.axis ?? 'left', data: s.data }))
        : [{ key: 'value', label, color: color ?? NVIDIA_THEME.chartLine, axis: 'left', data: data ?? [] }],
    [data, series, color, label],
  )
  const chartConfig = useMemo(
    () => Object.fromEntries(lines.map((l) => [l.key, { label: l.label, color: l.color }])),
    [lines],
  )
  const yMin = yDomain?.[0]
  const yMax = yDomain?.[1]
  const left = useMemo(
    () => yScaleOf(lines, 'left', yMin === undefined || yMax === undefined ? undefined : [yMin, yMax]),
    [lines, yMin, yMax],
  )
  const right = useMemo(
    () => (lines.some((l) => l.axis === 'right') ? yScaleOf(lines, 'right') : null),
    [lines],
  )

  // The axis ends at the page's newest sample (see useChartClock), so a series
  // that stopped gaining data slides out of view. Without a store (a chart
  // rendered on its own) the chart's own newest sample ends it, and it does
  // not scroll. With one, it scrolls continuously between samples unless the
  // operator asked for reduced motion, in which case it steps once per sample.
  const end =
    axisEnd ??
    lines.reduce<number | undefined>((newest, { data }) => {
      const last = data.at(-1)?.timestamp
      return last === undefined || (newest !== undefined && newest >= last) ? newest : last
    }, undefined)
  const windowMs = TIME_WINDOW_SECONDS[window] * 1000
  const model = useMemo<LiveModel>(
    () => ({
      lines,
      left,
      right,
      windowMs,
      end: end ?? undefined,
      clock: reducedMotion ? null : clock,
      running,
      hideTooltipLabel,
      tooltipLabel,
    }),
    [lines, left, right, windowMs, end, reducedMotion, clock, running, hideTooltipLabel, tooltipLabel],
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
        <LiveModelContext.Provider value={model}>
          <Frame left={left} right={right} />
        </LiveModelContext.Provider>
      </ChartContainer>
    </div>
  )
})
