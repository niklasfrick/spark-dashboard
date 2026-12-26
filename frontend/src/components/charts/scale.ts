/** The y-axis of one plot: where its top is, and what stands beside it. */

import { formatReading } from '@/lib/format'
import type { Unit } from '@/lib/dashboard/descriptions'
import type { Limits } from '@/lib/dashboard/limits'
import type { Reading } from '@/lib/dashboard/readings'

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

/**
 * The scale of a plot whose highest reading is `peak`: from zero to its full
 * scale, or to a round number above the peak. It is labelled at its limits, or
 * without any at its half and its top.
 *
 * A scale without a full scale can change its unit as the peak moves, so its
 * top label carries the unit whenever that is not the smallest one. One whose
 * full scale fixes the unit leaves it to the values shown beside it, `beside`,
 * and carries it while one of those is written in another.
 */
export function scaleOf(
  peak: number,
  { unit, max, limits }: { unit: Unit; max: number | null; limits: Limits | null },
  beside: readonly Reading[] = [],
): Scale {
  const reach = Math.max(peak, limits?.warning ?? 0, limits?.critical ?? 0)
  const { worth, name } = writtenIn(unit, max ?? reach)
  const top = max ?? niceTop(reach / worth, unit === 'count') * worth
  const label = (value: number) => TICK_NUMBER.format(value / worth)
  const apart = beside.some(
    (now) => name !== '' && now.state === 'value' && formatReading(now.value, unit).unit !== name,
  )

  if (limits) {
    // Either can be the only one with room for its label.
    const named = (value: number) => label(value) + (apart ? ` ${name}` : '')
    const marked = [
      { value: limits.warning, label: named(limits.warning), limit: 'warning' as const },
      { value: limits.critical, label: named(limits.critical), limit: 'critical' as const },
    ]
    return { top, ticks: [{ value: 0, label: '0' }, ...marked] }
  }
  const names = apart || (max === null && name !== '' && !SMALLEST.includes(name))
  return {
    top,
    ticks: [
      { value: 0, label: '0' },
      { value: top / 2, label: label(top / 2) },
      { value: top, label: label(top) + (names ? ` ${name}` : '') },
    ],
  }
}

/** A tick as it is written, its limit named where there is room for it. */
export const tickLabel = ({ label, limit }: Tick, named: boolean): string =>
  named && limit ? `${label} ${limit}` : label

export type YOf = (value: number) => number

/** Values onto a plot `height` px high, held inside it. */
export function yOf(top: number, height: number): YOf {
  return (value) => height - (Math.min(top, Math.max(0, value)) / top) * height
}

/** The baseline of each label that has room, the lower of two that meet
 *  staying. */
export function placeTicks(ticks: readonly Tick[], y: YOf, height: number): (Tick & { y: number })[] {
  let below = Infinity
  return ticks.flatMap((tick) => {
    const at = Math.min(height, Math.max(FIRST_BASELINE_PX, y(tick.value) + BASELINE_PX))
    if (below - at < LABEL_GAP_PX) return []
    below = at
    return [{ ...tick, y: at }]
  })
}
