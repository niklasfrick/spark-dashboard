import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { useLiveMotion } from '@/hooks/useLiveMotion'
import { useChartClock } from '@/hooks/useMetricsStore'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import type { LiveClock } from '@/lib/liveClock'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import { TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'
import { timeDomain } from './clock'
import type { PlotBox } from './layout'
import { acrossOf } from './paths'

/** The stretch of time a trend shows as it is rendered, and what moves it on
 *  from there. */
export interface TimeSpan {
  domain: [start: number, end: number]
  oldest: number
  windowMs: number
  /** What the axis scrolls on between samples. Null when it steps. */
  clock: LiveClock | null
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
  }
}

export interface TimeAxis {
  /** Puts what was drawn since the last frame in its place. */
  place: () => void
  /** The time at a place across the plot, as it is on screen now. */
  timeAt: (x: number) => number
  /** Where the plot's time starts on screen now. */
  start: () => number
}

/** How close to the plot's side a clock time may come before it is cut off. */
const CLOCK_INSET_PX = 13

/**
 * Moves a plot with time. Marks are drawn on time, not on pixels, so each
 * animation frame needs one transform for all of them, and one more for each
 * thing that keeps its own width: a clock mark, the peak, the reading line.
 * Nothing is drawn again and React does not render.
 *
 * What moves says so in the markup: `data-marks` on a group drawn in seconds,
 * `data-t` on a thing that stands at a time (`data-whole` if it is left out
 * rather than cut off at the plot's side), and `data-open` on the column that
 * reaches from its start to now.
 *
 * `crisp` moves the marks by whole pixels, for ones with straight sides and
 * gaps between them, which would shimmer in between.
 */
export function useTimeAxis(
  svg: RefObject<SVGSVGElement | null>,
  span: TimeSpan,
  plot: PlotBox,
  crisp: boolean,
): TimeAxis {
  const { domain, oldest, windowMs, clock } = span
  const { left, right } = plot
  const end = domain[1]
  const { origin } = acrossOf(domain, right - left)
  const running = useLiveMotion()
  const moving = useRef<{ marks: Element[]; anchors: SVGElement[]; open: SVGElement[] }>({
    marks: [],
    anchors: [],
    open: [],
  })
  const shown = useRef(domain)

  const moveTo = useCallback(
    (axisEnd: number) => {
      const [start, now] = timeDomain(axisEnd, oldest, windowMs)
      const pxPerMs = (right - left) / (now - start)
      const x = (t: number) => left + (t - start) * pxPerMs
      const offset = snap(x(origin), crisp ? 1 : STEPS_PER_PIXEL)
      const matrix = `matrix(${(pxPerMs * 1000).toFixed(7)},0,0,1,${offset},0)`
      for (const group of moving.current.marks) set(group, 'transform', matrix)
      for (const anchor of moving.current.anchors) {
        const at = snap(x(Number(anchor.dataset.t)))
        const inset = anchor.dataset.whole === undefined ? 0 : CLOCK_INSET_PX
        const inside = at >= left + inset && at <= right - inset
        set(anchor, 'transform', `translate(${inside ? at : -9999},0)`)
      }
      for (const column of moving.current.open) {
        const from = snap(x(Number(column.dataset.open))) + 1.75
        set(column, 'x', String(from))
        set(column, 'width', String(Math.max(0, right - 1.75 - from)))
      }
      shown.current = [start, now]
    },
    [oldest, windowMs, left, right, origin, crisp],
  )

  const place = useCallback(() => {
    const all = <E extends Element>(what: string) => [
      ...(svg.current?.querySelectorAll<E>(what) ?? []),
    ]
    moving.current = {
      marks: all('[data-marks]'),
      anchors: all('[data-t]'),
      open: all('[data-open]'),
    }
    // Held while the page is edited, where the clock itself runs on.
    moveTo(clock ? (running ? (clock.axisEnd(performance.now()) ?? end) : shown.current[1]) : end)
  }, [svg, moveTo, clock, running, end])

  // After every commit, before paint: what this render drew has no place yet.
  useLayoutEffect(place)

  useEffect(() => {
    if (!clock || !running) return
    let frame = requestAnimationFrame(function step() {
      const axisEnd = clock.axisEnd(performance.now())
      if (axisEnd !== null) moveTo(axisEnd)
      frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [clock, running, moveTo])

  const timeAt = useCallback(
    (x: number) => {
      const [start, now] = shown.current
      return start + ((x - left) / (right - left)) * (now - start)
    },
    [left, right],
  )
  const start = useCallback(() => shown.current[0], [])

  return { place, timeAt, start }
}

/** Finer than the eye tells a line's motion apart, and at a long window coarse
 *  enough that most frames leave the picture as it is. */
const STEPS_PER_PIXEL = 16

/** The nearest screen pixel, or the nearest of so many steps within one. */
function snap(x: number, steps = 1): number {
  const ratio = (globalThis.devicePixelRatio || 1) * steps
  return Math.round(x * ratio) / ratio
}

/** Writing an attribute has the browser style and paint the chart again, even
 *  when it says what it said before. */
function set(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value)
}
