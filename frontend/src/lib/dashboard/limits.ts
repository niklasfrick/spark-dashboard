/**
 * Whether a value is outside its limits now, and since when: the one rule
 * behind every saturated colour on the page.
 */

import type { DataPoint } from '@/lib/metricsHistoryStore'

/** The values a series is judged by, in the series' own unit. */
export interface Limits {
  warning: number
  critical: number
  /** The limits lie below the value: goodput is out of range when it drops. */
  below?: boolean
}

export interface LimitState {
  level: 'warning' | 'critical'
  /** Timestamp of the first sample of the excursion. Null for a value without
   *  a history, which cannot say. */
  since: number | null
}

/** A shorter spike shows in the plot only, so one reading cannot flash a plate. */
const HOLD_MS = 2000

/** Whether a value lies outside one limit. A value on an upper limit is at it,
 *  and counts; one on a lower limit still meets it. */
export function beyondLimit(value: number, limit: number, below = false): boolean {
  return below ? value < limit : value >= limit
}

/**
 * The state of a series: critical or warning when its newest run of samples
 * beyond that limit is at least two seconds long. The first sample back inside
 * ends it. `points` are oldest first, and should reach as far back as is kept,
 * or `since` is the edge of what was read.
 *
 * `now` is the current value, for a series without a history: that takes its
 * state at once.
 */
export function limitState(
  points: readonly DataPoint[],
  limits: Limits,
  now?: number | null,
): LimitState | null {
  for (const level of ['critical', 'warning'] as const) {
    const beyond = (value: number) => beyondLimit(value, limits[level], limits.below)

    if (points.length === 0) {
      if (now != null && beyond(now)) return { level, since: null }
      continue
    }

    let start = points.length
    while (start > 0 && beyond(points[start - 1].value)) start--
    const since = points[start]?.timestamp
    if (since !== undefined && points[points.length - 1].timestamp - since >= HOLD_MS) {
      return { level, since }
    }
  }
  return null
}
