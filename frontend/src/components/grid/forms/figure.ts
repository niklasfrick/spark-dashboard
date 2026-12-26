import type { ElementSize } from '@/hooks/useElementSize'
import type { Excursion, LimitState } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { NOT_REPORTED, formatReading } from '@/lib/format'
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
}: Pick<SeriesReading, 'now' | 'unit'>): { value: string; unit: string } {
  if (now.state === 'value') return formatReading(now.value, unit)
  return { value: now.state === 'pending' ? '--' : NOT_REPORTED, unit: '' }
}

/** By day amber is the weaker ground of the two, so it gets an ink edge. */
export const WARN_EDGE =
  'shadow-[inset_0_0_0_1.5px_var(--on-warn)] [[data-theme=night]_&]:shadow-none'

/** Width of one digit, against its size: B612's figures are all as wide. */
const DIGIT = 0.64

/** The digits a value may grow to, so that going from 99 to 100 moves nothing:
 *  the full scale's, or for a value without one, those of what it is now and
 *  four digits and a point. */
export function reservedDigits({ max, unit, now }: SeriesReading): number {
  const digits = (value: number) => formatReading(value, unit).value.length
  const current = now.state === 'value' ? digits(now.value) : 0
  // 99.9 is a digit longer than 100.
  const longest = max === null ? 5 : Math.max(digits(max), digits(max * 0.99))
  return Math.max(current, longest)
}

/** The width in px a value of this size needs at its longest. A unit share of
 *  0 is a value written without its unit. */
export function reservedWidth(reading: SeriesReading, size: number, unitShare = 0.36): number {
  const unit = unitShare > 0 ? readingText(reading).unit : ''
  const unitPx = Math.max(12, size * unitShare)
  return Math.ceil(
    reservedDigits(reading) * DIGIT * size + (unit ? 5 + unit.length * DIGIT * unitPx : 0),
  )
}

/** No figure that has the body to itself is smaller, where the box holds it. */
export const FIGURE_MIN_PX = 28

/** The largest figure, in steps of 4 px, that is at most `height` high and
 *  whose longest value fits `width`, plate and all. */
export function figureThatFits(
  reading: SeriesReading,
  { width, height }: ElementSize,
  unitShare: number,
): number {
  const digits = reservedDigits(reading) * DIGIT
  const unit = readingText(reading).unit.length * DIGIT * unitShare
  return Math.max(12, Math.floor(Math.min(height, (width - 20) / (digits + unit)) / 4) * 4)
}

/** A number on a scale, without its unit: "240", "102.4", "0". */
export function scaleNumber(value: number, { unit }: SeriesReading): string {
  return value === 0 ? '0' : formatReading(value, unit).value.replace(/\.0$/, '')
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
  return limits.below ? [warning, 1] : [0, warning]
}

/** The limits of a scale from its low end up, named. */
export function limitMarks({ limits }: SeriesReading): { name: string; value: number }[] {
  if (!limits) return []
  return [
    { name: 'warning', value: limits.warning },
    { name: 'critical', value: limits.critical },
  ].sort((a, b) => a.value - b.value)
}

/** A reading's text name: "GPU Power 142 W of 215". */
export function scaleLabel(reading: SeriesReading): string {
  const { value, unit } = readingText(reading)
  const of = reading.max === null ? '' : `of ${scaleNumber(reading.max, reading)}`
  return [reading.label, value, unit, of].filter(Boolean).join(' ')
}
