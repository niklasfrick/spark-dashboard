import type { SeriesReading } from '@/lib/dashboard/readings'
import { NOT_REPORTED, formatReading } from '@/lib/format'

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
  const current = now.state === 'value' ? formatReading(now.value, unit).value.length : 0
  return Math.max(current, max === null ? 5 : formatReading(max, unit).value.length)
}

/** The width in px a value of this size needs at its longest. */
export function reservedWidth(reading: SeriesReading, size: number, unitShare = 0.36): number {
  const unit = readingText(reading).unit
  const unitPx = Math.max(12, size * unitShare)
  return Math.ceil(
    reservedDigits(reading) * DIGIT * size + (unit ? 5 + unit.length * DIGIT * unitPx : 0),
  )
}
