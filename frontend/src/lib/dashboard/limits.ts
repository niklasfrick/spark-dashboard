/**
 * Whether a value is outside its limits now, and since when: the one rule
 * behind every saturated colour on the page.
 */

import { formatNumber, formatReading } from '@/lib/format'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import { longestStep } from '@/lib/samples'
import type { SeriesReading } from './readings'

/** The values a series is judged by, in the series' own unit. */
export interface Limits {
  warning: number
  critical: number
}

export interface LimitState {
  level: 'warning' | 'critical'
  /** Timestamp of the first sample of the excursion. Null for a value without
   *  a history, which cannot say. */
  since: number | null
}

/** A shorter spike shows in the plot only, so one reading cannot flash a plate. */
const HOLD_MS = 2000

/** Whether a value lies outside one limit. A value on the limit is at it, and
 *  counts. */
export function beyondLimit(value: number, limit: number): boolean {
  return value >= limit
}

/**
 * The state of a series: critical or warning when its newest run of samples
 * beyond that limit is at least two seconds long. The first sample back inside
 * ends it, and so does a gap in the data, since nobody saw the value stay out
 * over that. `points` are oldest first, and should reach as far back as is kept,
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
    const beyond = (value: number) => beyondLimit(value, limits[level])

    if (points.length === 0) {
      if (now != null && beyond(now)) return { level, since: null }
      continue
    }

    const newest = points[points.length - 1]
    if (!beyond(newest.value)) continue
    const longest = longestStep(points)
    let since = newest.timestamp
    for (let i = points.length - 1; i >= 0; i--) {
      const { timestamp, value } = points[i]
      if (!beyond(value) || since - timestamp > longest) break
      since = timestamp
    }
    if (newest.timestamp - since >= HOLD_MS) return { level, since }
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
    const count = `${formatNumber(now.value)} ${label.toLowerCase()}`
    return critical ? `Critical, ${count}` : count
  }
  const where = `above ${formatLimit(limits![state.level], unit)}`
  if (named) return critical ? `${label} critical, ${where}` : `${label} ${where}`
  return critical ? `Critical, ${where}` : `A${where.slice(1)}`
}

/** The worst miss of a target among the readings, in words: "Combined is below
 *  90 %". Null when every value reaches all of its own. */
export function missedTarget(readings: readonly SeriesReading[]): string | null {
  const misses = readings.flatMap(({ label, unit, now, targets }) => {
    const missed = targets.findIndex((target) => now.state === 'value' && now.value < target)
    return missed < 0
      ? []
      : [{ missed, sentence: `${label} is below ${formatLimit(targets[missed], unit)}` }]
  })
  if (misses.length === 0) return null
  return misses.reduce((worst, miss) => (miss.missed < worst.missed ? miss : worst)).sentence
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
