/** The y-axis of one plot: where its top is, and what stands beside it. */

import { formatReading } from '@/lib/format'
import type { Unit } from '@/lib/dashboard/descriptions'
import type { Limits } from '@/lib/dashboard/limits'
import { textWidth } from './labels'
import type { Track } from './track'

const NICE_STEPS = [1, 1.5, 2, 3, 4, 5, 6, 8, 10]
/** Keeps a line at its peak off the plot's top edge. */
const HEADROOM = 1.02
/** The least distance between the baselines of two labels. */
const LABEL_GAP_PX = 14
/** A 12 px label's baseline below the value it names, and at the plot's top. */
const BASELINE_PX = 4
const FIRST_BASELINE_PX = 9

export interface Tick {
  value: number
  label: string
  /** Which limit it marks. */
  limit?: 'warning' | 'critical'
}

export interface Scale {
  top: number
  /** Lowest first. */
  ticks: Tick[]
  /** A reading above zero stands on it. */
  used: boolean
}

/**
 * The end of a scale that has no full scale of its own: the peak, rounded up to
 * a number that reads at a glance. A scale that counts whole things ends on an
 * even number, so its half is one too.
 */
export function niceTop(peak: number, counts = false): number {
  const target = (counts ? Math.max(peak, 1) : peak) * HEADROOM
  if (!(target > 0)) return 1
  const power = 10 ** Math.floor(Math.log10(target))
  const tops = NICE_STEPS.map((step) => Number((step * power).toPrecision(3)))
  return tops.find((top) => top >= target && (!counts || top % 2 === 0)) ?? 10 * power
}

/** What the units a value is written in are worth in the unit it is kept in. */
const WORTH: Record<string, number> = {
  KB: 1024,
  MB: 1024 ** 2,
  GB: 1024 ** 3,
  s: 1000,
  min: 60_000,
}
/** Written without a unit on the scale: the smallest of its kind. */
const SMALLEST = ['KB', 'KB/s', 'ms']

/** A peak of 784 MB or more would round up to 1,000 MB, which is 1 GB. */
const ROUNDS_ON = 1024 / 784

/** The unit a scale reaching `peak` is labelled in, the one the peak itself is
 *  written in, so a figure beside the plot and the scale agree. */
function writtenIn(unit: Unit, peak: number): { worth: number; name: string } {
  if (unit === 'mib') return { worth: 1024, name: '' }
  if (!scalesItsUnit(unit)) return { worth: 1, name: '' }
  const { unit: name } = formatReading(peak, unit)
  return { worth: WORTH[name.split('/')[0]] ?? 1, name }
}

/** Whether two values of this unit can be written in different ones: 900 KB/s
 *  and 1.2 MB/s. Such a value never stands without its unit. */
export function scalesItsUnit(unit: Unit): boolean {
  return unit === 'bytes' || unit === 'bytes-per-sec' || unit === 'ms'
}

const TICK_NUMBER = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 })
const SHORT_NUMBER = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3, notation: 'compact' })

/** The longest label of a scale that ends at a round number, whatever its peak.
 *  The plot beside it keeps this much room from the first reading on, or its
 *  edge would move whenever the peak gained a digit. */
const LONGEST_LABEL: Partial<Record<Unit, string>> = {
  bytes: '800 MB',
  'bytes-per-sec': '800 MB/s',
  ms: '1.5 min',
}

/**
 * The scale of a plot whose highest reading is `peak`: from zero to its full
 * scale, or to a round number above the peak. It is labelled at its limits, or
 * without any at its half and its top. Readings that are all zero have a zero
 * and no more: any end would be made up.
 *
 * A scale without a full scale can change its unit as the peak moves, so its
 * top label carries the unit whenever that is not the smallest one. One whose
 * full scale fixes the unit leaves it to the values shown beside it, unless
 * they are `apart`: written in units of their own.
 */
export function scaleOf(
  peak: number,
  { unit, max, limits }: { unit: Unit; max: number | null; limits: Limits | null },
  apart = false,
): Scale {
  // Nothing above zero gives a scale no end to name.
  if (!(peak > 0) && max === null && !limits) {
    return { top: niceTop(0), ticks: [{ value: 0, label: '0' }], used: false }
  }
  const used = peak > 0
  const reach = Math.max(peak, limits?.warning ?? 0, limits?.critical ?? 0)
  const { worth, name } = writtenIn(unit, max ?? (unit === 'ms' ? reach : reach * ROUNDS_ON))
  const top = max ?? niceTop(reach / worth, unit === 'count') * worth
  const label = (value: number) =>
    (value / worth < 10_000 ? TICK_NUMBER : SHORT_NUMBER).format(value / worth)

  if (limits) {
    const marked = [
      { value: limits.warning, label: label(limits.warning), limit: 'warning' as const },
      { value: limits.critical, label: label(limits.critical), limit: 'critical' as const },
    ]
    return { top, used, ticks: [{ value: 0, label: '0' }, ...marked] }
  }
  const names = name !== '' && (apart || (max === null && !SMALLEST.includes(name)))
  return {
    top,
    used,
    ticks: [
      { value: 0, label: '0' },
      { value: top / 2, label: label(top / 2) },
      { value: top, label: label(top) + (names ? ` ${name}` : '') },
    ],
  }
}

/** The width in px of the widest label a series' scale can have. */
export function labelsWidth(
  traits: { unit: Unit; max: number | null; limits: Limits | null },
  { named = false, apart = false } = {},
): number {
  const labels =
    traits.max === null && !traits.limits
      ? [LONGEST_LABEL[traits.unit] ?? '8,000']
      : scaleOf(0, traits, apart).ticks.map((tick) => tickLabel(tick, named))
  return Math.max(...labels.map((label) => textWidth(label)))
}

/** A tick as it is written, its limit named where there is room for it. */
export const tickLabel = ({ label, limit }: Tick, named: boolean): string =>
  named && limit ? `${label} ${limit}` : label

export type YOf = (value: number) => number

/** Values onto a plot `height` px high, held inside it. */
export function yOf(top: number, height: number): YOf {
  return (value) => height - (Math.min(top, Math.max(0, value)) / top) * height
}

/** How far down a plot a track of values is. */
export const on = (y: YOf, track: Track): Track => track.map(({ t, value }) => ({ t, value: y(value) }))

/** The baseline of each label that has room, the lower of two that meet
 *  staying. Two limits that meet move apart instead, where all have room then: a
 *  value beyond the upper one is read against that. */
export function placeTicks(ticks: readonly Tick[], y: YOf, height: number): (Tick & { y: number })[] {
  const own = ({ value }: Tick) =>
    Math.min(height, Math.max(FIRST_BASELINE_PX, y(value) + BASELINE_PX))
  const [warning, critical] = ticks.filter(({ limit }) => limit).map(own)
  const upper = Math.max(FIRST_BASELINE_PX, (warning + critical - LABEL_GAP_PX) / 2)
  const moved = { warning: upper + LABEL_GAP_PX, critical: upper }
  const apart = warning - critical < LABEL_GAP_PX && moved.warning + LABEL_GAP_PX <= height

  let below = Infinity
  return ticks.flatMap((tick) => {
    const at = apart && tick.limit ? moved[tick.limit] : own(tick)
    if (below - at < LABEL_GAP_PX) return []
    below = at
    return [{ ...tick, y: at }]
  })
}
