/**
 * Whether a value is outside its limits now, and since when: the one rule
 * behind every saturated colour on the page.
 */

import { formatReading } from '@/lib/format'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import type { SeriesReading } from './readings'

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

/** A reading outside its limits now. */
export interface Excursion {
  reading: SeriesReading
  state: LimitState
}

/** The readings outside their limits, worst first. `history` gives the samples
 *  kept under a series key, as far back as there are any. */
export function excursions(
  readings: readonly SeriesReading[],
  history: (key: string) => readonly DataPoint[],
): Excursion[] {
  const found = readings.flatMap((reading): Excursion[] => {
    const { limits, now } = reading
    // A series that has gone silent is not outside its limits now, whatever its
    // last samples were.
    if (!limits || now.state !== 'value') return []
    const state = limitState(reading.history ? history(reading.history) : [], limits, now.value)
    return state ? [{ reading, state }] : []
  })
  return [
    ...found.filter(({ state }) => state.level === 'critical'),
    ...found.filter(({ state }) => state.level === 'warning'),
  ]
}

/** An excursion in words: "Above 70 °C", "Critical, above 90 %". `named` says
 *  which series, on a panel that shows several. */
export function excursionSentence({ reading, state }: Excursion, named: boolean): string {
  const { label, unit, limits, now } = reading
  const critical = state.level === 'critical'
  // A count has no limit worth naming: that there are any is the news.
  if (unit === 'count' && now.state === 'value') {
    const count = `${now.value} ${label.toLowerCase()}`
    return critical ? `Critical, ${count}` : count
  }
  const where = `${limits?.below ? 'below' : 'above'} ${formatLimit(limits![state.level], unit)}`
  if (named) return critical ? `${label} critical, ${where}` : `${label} ${where}`
  return critical ? `Critical, ${where}` : `${where[0].toUpperCase()}${where.slice(1)}`
}

/** A limit as it is written: "70 °C", "102.4 GB", "99 %". */
export function formatLimit(limit: number, unit: SeriesReading['unit']): string {
  const { value, unit: symbol } = formatReading(limit, unit)
  return `${value.replace(/\.0$/, '')} ${symbol}`.trimEnd()
}

/** As far back as the history reaches. */
const HISTORY_MS = 900_000

/** How long a state has held: "4 s", "1 min 31 s". */
export function formatHeld(ms: number): string {
  if (ms >= HISTORY_MS) return `over ${HISTORY_MS / 60_000} min`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`
}
