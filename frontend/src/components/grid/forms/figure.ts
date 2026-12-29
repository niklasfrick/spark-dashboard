import { textWidth } from '@/components/charts/labels'
import { scalesItsUnit } from '@/components/charts/scale'
import type { ElementSize } from '@/hooks/useElementSize'
import type { Excursion, LimitState } from '@/lib/dashboard/limits'
import type { Unit } from '@/lib/dashboard/descriptions'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { NOT_REPORTED, NO_READING, formatNumber, formatReading, noReading } from '@/lib/format'
import type { TimeWindow } from '@/types/events'

/** What every form of current values draws from. */
export interface ValueFormProps {
  /** The ones this form draws: `readingsFor` has picked them. */
  readings: readonly SeriesReading[]
  /** The room below the header, in px. */
  size: ElementSize
  /** The whole panel, which the figure sizes are a share of. */
  panel: ElementSize
  /** What the low, the peak and the average are of. */
  window: TimeWindow
  /** The readings outside their limits. */
  outside: readonly Excursion[]
}

export type Level = LimitState['level'] | null

export function levelOf(outside: readonly Excursion[], { id }: SeriesReading): Level {
  return outside.find(({ reading }) => reading.id === id)?.state.level ?? null
}

/** A reading in words: its number and its unit apart. */
export function readingText({
  now,
  unit,
  max,
  fullTo,
}: Pick<SeriesReading, 'now' | 'unit' | 'max' | 'fullTo'>): { value: string; unit: string } {
  if (now.state === 'value') {
    const text = formatReading(now.value, unit, max)
    return fullTo && now.value <= fullTo ? { ...text, value: formatNumber(now.value) } : text
  }
  return { value: now.state === 'pending' ? noReading(now.served) : NOT_REPORTED, unit: '' }
}

/** Whether two values of a series can be written in different units. */
export const changesUnit = ({ unit, max }: Pick<SeriesReading, 'unit' | 'max'>) =>
  scalesItsUnit(unit) && max === null

/** Another number of a reading's series, such as its peak: with no unit, which
 *  its value shows, unless that can be another. A peak of 4.20 s beside 210 ms
 *  would otherwise read as 4.20 ms. */
export function inUnitOf(reading: SeriesReading, value: number): { value: string; unit: string } {
  const text = formatReading(value, reading.unit, reading.max)
  return changesUnit(reading) ? text : { ...text, unit: '' }
}

/** By day amber is the weaker ground of the two, so it gets an ink edge. */
export const WARN_EDGE =
  'shadow-[inset_0_0_0_1.5px_var(--on-warn)] [[data-theme=night]_&]:shadow-none'

/** The longest number and the longest unit `formatReading` writes for what a
 *  machine or an engine reads. */
const LONGEST: Record<Unit, [value: string, unit: string]> = {
  percent: ['100', '%'],
  'percent-tenths': ['99.9', '%'],
  celsius: ['100', '°C'],
  watts: ['999', 'W'],
  mhz: ['9,999', 'MHz'],
  bytes: ['999.9', 'MB'],
  'bytes-per-sec': ['999.9', 'MB/s'],
  mib: ['999.9', 'GB'],
  'tokens-per-sec': ['999,999', 'tok/s'],
  tokens: ['999.9M', 'tok'],
  ms: ['59.99', 'min'],
  count: ['9,999', ''],
  'per-step': ['999.9', '/step'],
  'tokens-per-draft': ['99.99', '/draft'],
}
/** A count since the engine started, rather than of what it holds now. */
const LONGEST_TOTAL = '9,999,999'

/**
 * What a series says at its longest. All room for a value is reserved by this,
 * and none by the value itself: a panel laid out for the 900 KB/s it reads
 * would be drawn anew at 1.2 MB/s.
 */
export function longestText({
  unit,
  max,
  charted,
  fullTo,
}: Pick<SeriesReading, 'unit' | 'max' | 'charted' | 'fullTo'>): { value: string; unit: string } {
  const [value, symbol] = LONGEST[unit]
  if (fullTo) return { value: formatNumber(fullTo), unit: symbol }
  if (max === null) return { value: unit === 'count' && !charted ? LONGEST_TOTAL : value, unit: symbol }
  // A power draw is read against the highest one seen, where there is no limit.
  if (unit === 'watts') return { value: max < 1000 ? value : LONGEST.mhz[0], unit: symbol }
  // 99.9 is a digit longer than 100.
  const [full, under] = [max, max * 0.99].map((end) => formatReading(end, unit, max))
  return under.value.length > full.value.length ? under : full
}

/** A detail with every number as long as the longest in it: "24.0 GB / 48.0 GB"
 *  keeps the room it needs when the first of them is 9.8. */
export function longestDetail(detail: string): string {
  const numbers = detail.match(/[\d.,]+/g) ?? []
  const longest = numbers.reduce((most, one) => (one.length > most.length ? one : most), '')
  return detail.replace(/[\d.,]+/g, longest)
}

/** Whether a name stands beside the mark of its series. In a panel of one color
 *  that would tell nothing. */
export const hasKeys = (readings: readonly SeriesReading[]) =>
  new Set(readings.map(({ color }) => color)).size > 1

/** The width in px of the words in place of a value, for a series that can have
 *  any. They have one size. */
export function wordsWidth({ now, awaited }: SeriesReading): number {
  if (now.state === 'not-reported') return Math.ceil(textWidth(NOT_REPORTED))
  return awaited ? Math.ceil(textWidth(NO_READING)) : 0
}

/** The width in px a value of this size takes at its longest, or the words in
 *  its place. A unit share of 0 is a value written without its unit. */
export function reservedWidth(reading: SeriesReading, size: number, unitShare = 0.36): number {
  const words = wordsWidth(reading)
  if (reading.now.state === 'not-reported') return words
  const { value, unit } = longestText(reading)
  const unitPx = Math.max(12, Math.round(size * unitShare))
  return Math.max(
    words,
    Math.ceil(
      textWidth(value, true, size) +
        (unit && unitShare > 0 ? UNIT_GAP_PX + textWidth(unit, false, unitPx) : 0),
    ),
  )
}

/** The largest total a form keeps room for in full, the most digits first. */
const FULL_TOTALS = [999_999_999_999, 99_999_999_999, 9_999_999_999, 999_999_999]

/**
 * The readings, their token totals written in full where the form has the room:
 * 4.6M stands still for 100,000 tokens, 4,589,351 for none. `fits` is whether
 * the form, laid out as it is for 4.6M, holds all of these at their longest. So
 * a full total only takes empty room, and as much of it whatever it reads.
 */
export function withFullTotals(
  readings: readonly SeriesReading[],
  fits: (longer: readonly SeriesReading[]) => boolean,
): readonly SeriesReading[] {
  for (const fullTo of FULL_TOTALS) {
    const longer = readings.map((reading) =>
      reading.unit === 'tokens' ? { ...reading, fullTo } : reading,
    )
    if (fits(longer)) return longer
  }
  return readings
}

/** From a number to its unit. */
export const UNIT_GAP_PX = 5

/** No figure that has the body to itself is smaller, where the box holds it. */
export const FIGURE_MIN_PX = 28

/** Whether the longest value of a figure of this size fits `width`, plate and
 *  all. */
export const figureFits = (
  reading: SeriesReading,
  size: number,
  width: number,
  unitShare: number,
) => reservedWidth(reading, size, unitShare) <= width - 20

/** The largest figure, in steps of 4 px, that is at most `height` high and
 *  whose longest value fits `width`. */
export function figureThatFits(
  reading: SeriesReading,
  { width, height }: ElementSize,
  unitShare: number,
): number {
  let size = Math.max(12, Math.floor(height / 4) * 4)
  while (size > 12 && !figureFits(reading, size, width, unitShare)) size -= 4
  return size
}

/** A number on a full scale, whose unit is that of the value beside it: "240",
 *  "102.4", "0". */
export function scaleNumber(value: number, { unit, max }: SeriesReading): string {
  return value === 0 ? '0' : formatReading(value, unit, max).value.replace(/\.0$/, '')
}

/** How far along its scale a value is, from 0 to 1. */
export function shareOfScale(value: number, { max }: SeriesReading): number {
  return max === null ? 0 : Math.min(1, Math.max(0, value / max))
}

/** The part of a scale inside the limits, in shares of it. */
export function inRange(reading: SeriesReading): [from: number, to: number] | null {
  const { limits } = reading
  if (!limits) return null
  const warning = shareOfScale(limits.warning, reading)
  return [0, warning]
}

/** The limits of a scale from its low end up, or the targets, which have no
 *  name of their own. */
export function limitMarks({
  limits,
  targets,
}: SeriesReading): { name?: 'warning' | 'critical'; value: number }[] {
  if (!limits) return targets.map((value) => ({ value }))
  return [
    { name: 'warning', value: limits.warning },
    { name: 'critical', value: limits.critical },
  ]
}

/** A reading's text name: "GPU power 142 W of 215". */
export function scaleLabel(reading: SeriesReading): string {
  const { value, unit } = readingText(reading)
  const of = reading.max === null ? '' : `of ${scaleNumber(reading.max, reading)}`
  return [reading.label, value, unit, of].filter(Boolean).join(' ')
}
