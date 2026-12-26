/** The time axis: the stretch of time it shows, and its marks. */

/** The least time the axis spans, so the first few samples after the backend
 *  starts are not each stretched across a fifth of the chart. */
const MIN_SPAN_MS = 10_000
const MINUTE_MS = 60_000
/** Minutes between two clock marks, finest first. */
const CLOCK_STEPS = [1, 2, 5, 10, 15]
/** The least room between two clock marks. */
const CLOCK_GAP_PX = 42

/**
 * The stretch of time the axis shows when it ends at `end`: all the history
 * there is, so a line fills the plot from the first sample on, until that is
 * the panel's window and the axis scrolls.
 */
export function timeDomain(end: number, oldest: number, windowMs: number): [number, number] {
  return [Math.max(end - windowMs, Math.min(oldest, end - MIN_SPAN_MS)), end]
}

/** The whole minutes to mark on an axis, one step past its end, so a mark is
 *  already drawn when it scrolls in. */
export function clockTicks([start, end]: [number, number], width: number): number[] {
  const minutePx = (width / (end - start)) * MINUTE_MS
  const minutes =
    CLOCK_STEPS.find((step) => step * minutePx >= CLOCK_GAP_PX) ?? CLOCK_STEPS[CLOCK_STEPS.length - 1]
  const step = minutes * MINUTE_MS
  const ticks: number[] = []
  for (let t = Math.ceil(start / step) * step; t <= end + step; t += step) ticks.push(t)
  return ticks
}

const CLOCK = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const CLOCK_SECONDS = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' })

/** "12:09", in the viewer's time zone. */
export const clockTime = (t: number) => CLOCK.format(t)
/** "12:08:58". */
export const clockTimeWithSeconds = (t: number) => CLOCK_SECONDS.format(t)
