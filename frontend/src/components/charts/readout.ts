/** What a plot reads at one time, for the reading line's tag. */

import { formatReading } from '@/lib/format'
import type { Unit } from '@/lib/dashboard/descriptions'
import type { SeriesReading } from '@/lib/dashboard/readings'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import { clockTimeWithSeconds } from './clock'
import { textWidth } from './labels'
import { sampleInterval } from './line'
import { scalesItsUnit, yOf } from './scale'

/** One series' reading at the line. */
export interface ReadValue {
  /** Null in a plot of one series, which its panel names. */
  label: string | null
  value: number
  unit: Unit
  /** The height of its dot. Null for a reading that has no height. */
  y: number | null
}

/** What a chart reads at a time, per row. Empty where it has nothing. */
export type ReadAt = (t: number) => ReadValue[]

/** What the lines of one plot read: each series that has a reading there. */
export function readSeries(
  lines: readonly { reading: SeriesReading; data: readonly DataPoint[] }[],
  top: number,
  height: number,
): ReadAt {
  const y = yOf(top, height)
  return (t) =>
    lines.flatMap(({ reading: { label, unit }, data }) => {
      const at = readingAt(data, t)
      if (!at) return []
      return [{ label: lines.length > 1 ? label : null, value: at.value, unit, y: y(at.value) }]
    })
}

/** The reading nearest a time, or undefined where the series has none near it:
 *  before it began, in a gap, after it went silent. */
export function readingAt(data: readonly DataPoint[], t: number): DataPoint | undefined {
  const near = nearest(data, t)
  return near && Math.abs(near.timestamp - t) <= sampleInterval(data) * 2 ? near : undefined
}

/** The reading nearest a time, however far away. */
export function nearest(data: readonly DataPoint[], t: number): DataPoint | undefined {
  let lo = 0
  let hi = data.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (data[mid].timestamp < t) lo = mid + 1
    else hi = mid
  }
  const before = data[lo - 1]
  return before && t - before.timestamp < data[lo].timestamp - t ? before : data[lo]
}

/** A name with its value, or the time on its own. */
type TagPiece = [label: string | null, value: string | null]

/**
 * The words of a tag. The chart the operator is on says the time and the unit
 * as well; the others leave them to it, except a unit that changes with its
 * value. A unit all values share is said once.
 */
export function tagPieces(values: readonly ReadValue[], at: number | null): TagPiece[] {
  const written = values.map(({ value, unit }) => formatReading(value, unit))
  const shared = written.every(({ unit }) => unit === written[0].unit)
  const pieces = values.map(({ label, unit }, i): TagPiece => {
    const withUnit =
      (at !== null || scalesItsUnit(unit)) && (!shared || i === values.length - 1)
    const { value, unit: symbol } = written[i]
    return [label, withUnit ? `${value} ${symbol}`.trimEnd() : value]
  })
  return at === null ? pieces : [[clockTimeWithSeconds(at), null], ...pieces]
}

/** Between two words of a tag. */
const WORD_GAP_PX = 6

interface TagWord {
  text: string
  strong: boolean
  x: number
  line: number
}

/** Sets a tag's words on as few lines as the room allows, and no name on
 *  another line than its value. */
export function setTag(
  pieces: readonly TagPiece[],
  room: number,
): { words: TagWord[]; width: number; lines: number } {
  const words: TagWord[] = []
  let x = 0
  let line = 0
  let width = 0
  for (const [label, value] of pieces) {
    const piece = [
      { text: label, strong: false },
      { text: value, strong: true },
    ].flatMap(({ text, strong }) =>
      text === null ? [] : [{ text, strong, wide: textWidth(text, strong) + WORD_GAP_PX }],
    )
    if (x > 0 && x + piece.reduce((sum, { wide }) => sum + wide, -WORD_GAP_PX) > room) {
      line += 1
      x = 0
    }
    for (const { text, strong, wide } of piece) {
      words.push({ text, strong, x, line })
      x += wide
      width = Math.max(width, x - WORD_GAP_PX)
    }
  }
  return { words, width, lines: line + 1 }
}

/** A value on its own on the plot, with its unit only where that can change. */
export function writeValue(value: number, unit: Unit): string {
  return tagPieces([{ label: null, value, unit, y: null }], null)[0][1] ?? ''
}
