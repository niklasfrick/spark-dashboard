import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { useLiveMotion } from '@/hooks/useLiveMotion'
import { useChartClock } from '@/hooks/useMetricsStore'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import type { LiveClock } from '@/lib/liveClock'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import { TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'
import { timeDomain } from './clock'
import { everyStep, frameTime, set, snap, type AxisEnd } from './frame'
import type { PlotBox } from './layout'
import { settlingTime } from './line'
import { acrossOf } from './paths'

/** The stretch of time a trend shows as it is rendered, and what moves it on
 *  from there. */
export interface TimeSpan {
  domain: [start: number, end: number]
  oldest: number
  windowMs: number
  /** What the axis scrolls on between samples. Null when it steps. */
  clock: LiveClock | null
  /** How far behind the clock the axis ends. */
  lag: number
}

/**
 * The axis ends at the page's newest sample, so a series that stopped gaining
 * data slides out of view. It scrolls between samples, unless the operator
 * asked for reduced motion: then it steps once per sample.
 */
export function useTimeSpan(series: readonly (readonly DataPoint[])[], window: TimeWindow): TimeSpan {
  const reducedMotion = usePrefersReducedMotion()
  const { clock, axisEnd } = useChartClock(!reducedMotion)
  const end = axisEnd ?? 0
  const oldest = Math.min(end, ...series.flatMap((data) => data[0]?.timestamp ?? []))
  const windowMs = TIME_WINDOW_SECONDS[window] * 1000
  return {
    domain: timeDomain(end, oldest, windowMs),
    oldest,
    windowMs,
    clock: reducedMotion ? null : clock,
    lag: 0,
  }
}

/** The same span for lines of these readings, so that they come into view as
 *  they stay. */
export function settledSpan(span: TimeSpan, plot: PlotBox, data: readonly DataPoint[]): TimeSpan {
  const { domain, oldest, windowMs } = span
  const lag = settlingTime(acrossOf(domain, plot.right - plot.left).pxPerMs, data)
  return { ...span, lag, domain: timeDomain(domain[1] - lag, oldest, windowMs) }
}

export interface TimeAxis {
  /** Puts what was drawn since the last frame in its place. */
  place: () => void
  /** The time at a place across the plot, as it is on screen now. */
  timeAt: (x: number) => number
  /** Where the plot's time starts on screen now. */
  start: () => number
  /** For what stands at its end. */
  end: AxisEnd
}

/** How close to the plot's side a clock time may come before it is cut off. */
const CLOCK_INSET_PX = 13

/**
 * Moves a plot with time. Marks are drawn on time, not on pixels, so each
 * animation frame needs one transform for all of them, and one more for the
 * things that keep their own width: the clock's marks, the peak, the reading
 * line. Nothing is drawn again and React does not render.
 *
 * What moves says so in the markup: `data-marks` on a group drawn in seconds,
 * `data-drift` on a group of things of which each says in `data-t` what time it
 * stands at (`data-whole` if it is left out rather than cut off at the plot's
 * side), and `data-open` with `data-end` on a column that reaches from its start
 * to now, and no further than its end.
 *
 * All charts of a page move by the time of the frame, so they move as one, and
 * by as much however late in the frame their turn comes.
 */
export function useTimeAxis(
  svg: RefObject<SVGSVGElement | null>,
  span: TimeSpan,
  plot: PlotBox,
): TimeAxis {
  const { domain, oldest, windowMs, clock, lag } = span
  const { left, right } = plot
  const end = domain[1]
  const endAt = useCallback(
    (time: number) => {
      const at = clock?.axisEnd(time) ?? null
      return at === null ? null : at - lag
    },
    [clock, lag],
  )
  const { origin } = acrossOf(domain, right - left)
  const running = useLiveMotion()
  const moving = useRef<Record<'marks' | 'drifts' | 'anchors' | 'open', SVGElement[]>>({
    marks: [],
    drifts: [],
    anchors: [],
    open: [],
  })
  const shown = useRef(domain)
  /** What the marks were last moved by. */
  const moved = useRef('')

  const moveTo = useCallback(
    (axisEnd: number) => {
      const [start, now] = timeDomain(axisEnd, oldest, windowMs)
      shown.current = [start, now]
      const pxPerMs = (right - left) / (now - start)
      const offset = snap(left + (origin - start) * pxPerMs)
      const matrix = `matrix(${(pxPerMs * 1000).toFixed(7)},0,0,1,${offset},0)`
      if (matrix === moved.current) return
      moved.current = matrix
      const x = (t: string | undefined) => offset + snap((Number(t) - origin) * pxPerMs)
      for (const group of moving.current.marks) set(group, 'transform', matrix)
      for (const group of moving.current.drifts) set(group, 'transform', `translate(${offset},0)`)
      for (const anchor of moving.current.anchors) {
        // The same from one frame to the next, once the axis scrolls.
        const at = x(anchor.dataset.t)
        const inset = anchor.dataset.whole === undefined ? 0 : CLOCK_INSET_PX
        const inside = at >= left + inset && at <= right - inset
        set(anchor, 'transform', `translate(${inside ? at - offset : -9999},0)`)
      }
      for (const column of moving.current.open) {
        const from = x(column.dataset.open) + 1.75
        const to = Math.min(right, x(column.dataset.end)) - 1.75
        set(column, 'width', String(Math.max(0, to - from)))
        if (to > from) set(column, 'x', String(from))
      }
    },
    [oldest, windowMs, left, right, origin],
  )

  const endOn = useCallback(
    // Held while the page is edited, where the clock itself runs on.
    (now: number) => (clock ? (running ? (endAt(now) ?? end) : shown.current[1]) : end),
    [clock, running, endAt, end],
  )

  const place = () => {
    const all = (what: string) => [...(svg.current?.querySelectorAll<SVGElement>(what) ?? [])]
    moving.current = {
      marks: all('[data-marks]'),
      drifts: all('[data-drift]'),
      anchors: all('[data-t]'),
      open: all('[data-open]'),
    }
    moved.current = ''
    moveTo(endOn(frameTime()))
  }

  // After every commit, before paint: what this render drew has no place yet.
  useLayoutEffect(place)

  useEffect(() => {
    if (!clock || !running) return
    return everyStep(
      () => (right - left) / (shown.current[1] - shown.current[0]),
      (now) => {
        const axisEnd = endAt(now)
        if (axisEnd !== null) moveTo(axisEnd)
      },
    )
  }, [clock, endAt, running, moveTo, left, right])

  const timeAt = useCallback(
    (x: number) => {
      const [start, now] = shown.current
      return start + ((x - left) / (right - left)) * (now - start)
    },
    [left, right],
  )
  const start = useCallback(() => shown.current[0], [])

  const runs = clock !== null && running
  const axisEnd = useMemo<AxisEnd>(() => ({ at: endOn, runs }), [endOn, runs])

  return { place, timeAt, start, end: axisEnd }
}
