/** What a trend keeps in the box it has: its gutters, and which words fit. */

import { reservedWidth } from '@/components/grid/forms/figure'
import type { ElementSize } from '@/hooks/useElementSize'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { textWidth } from './labels'

/** Room for the pointer and its distance to a number beside it. */
export const TICK_OFFSET_PX = 15
const TICK_END_PX = 3
/** Room for the pointer alone. */
const POINTER_PX = 12
const CLOCK_PX = 18

/** The plot's box inside the trend's, in px. Its top is at zero. */
export interface PlotBox {
  left: number
  right: number
  height: number
}

/** The least a plot can be and still show a shape. */
export const PLOT_MIN = { width: 60, height: 24 }

/** Under this the plot has no words at all. */
export const WORDS_FROM = { width: 180, height: 64 }
const isBare = ({ width, height }: ElementSize) =>
  width < WORDS_FROM.width || height < WORDS_FROM.height

interface PlotLayout {
  plot: PlotBox
  /** Room for the scale's numbers. */
  numbers: boolean
  /** Room for the clock below the plot. */
  clock: boolean
}

/** Whether limits are named as well as numbered: "70 warning". */
export const namesLimits = ({ width, height }: ElementSize) => width >= 376 && height >= 150

/** One plot, its scale at the right beside the pointer. `scale` is the width of
 *  the widest number on it. */
export function plotLayout(size: ElementSize, scale: number): PlotLayout {
  const numbers = !isBare(size)
  const clock = numbers && size.height >= 84
  return {
    numbers,
    clock,
    plot: {
      left: 0,
      right: Math.round(size.width - (numbers ? TICK_OFFSET_PX + scale + TICK_END_PX : POINTER_PX)),
      height: Math.round(size.height - (clock ? CLOCK_PX : 0)),
    },
  }
}

/** Several lines in one plot: the scale at the left, and each line's name at
 *  its end, unless `names` is 0. */
export function overlayLayout(size: ElementSize, scale: number, names: number): PlotLayout {
  const { numbers, clock, plot } = plotLayout(size, 0)
  if (!numbers) return { numbers, clock, plot: { ...plot, right: size.width } }
  return {
    numbers,
    clock,
    plot: {
      left: Math.round(scale + 8),
      right: Math.round(size.width - (names > 0 ? names + 12 : 0)),
      height: plot.height,
    },
  }
}

interface RowsLayout {
  /** The room each row has, rule and padding included. */
  rowHeight: number
  /** The width of the column the names and values stand in. */
  names: number
  /** Each row's plot, `top` being its distance from the top of its row. */
  plot: PlotBox & { top: number }
  /** The two ends of each row's scale are labelled. */
  numbers: boolean
  /** The size of a row's value, and whether it stands under the row's name or
   *  beside it. */
  figure: number
  under: boolean
}

const ROW_PADDING_PX = 5
/** A row's name, and what its value takes against its own size. */
const NAME_LINE_PX = 15
const FIGURE_LINE = 1.15
/** From a name to the value under it, where that can get a plate: the plate
 *  reaches 3 px over the digits, and keeps 4 px from the words, which
 *  overhang their line. */
export const PLATE_LEAD_PX = 8
/** A value beside its name instead of under it. */
const INLINE_FIGURE_PX = 14
/** Of the box, what the names and values take at most where a smaller value
 *  still fits. */
const NAMES_SHARE = 0.45
export const VALUE_UNIT_SHARE = 0.5
const NAME_GAP_PX = 8
/** The sides of a value's plate. */
const PLATE_PX = 14

/** What the names and values of all rows need, in px: `value` the widest
 *  value at a size, `inline` the widest name and value beside each other. */
interface RowNeeds {
  count: number
  inline: number
  value: (size: number) => number
  /** A value can stand on the plate of a state. */
  plated: boolean
}

/** The same of these readings, whatever their values grow to. */
export function rowNeeds(readings: readonly SeriesReading[]): RowNeeds {
  const value = (reading: SeriesReading, size: number) =>
    // A row that never has a value has its words where its plot would be.
    reading.now.state === 'not-reported'
      ? 0
      : reservedWidth(reading, size, VALUE_UNIT_SHARE) + (reading.limits ? PLATE_PX : 0)
  return {
    count: readings.length,
    inline: Math.max(
      ...readings.map(
        (one) => textWidth(one.label) + NAME_GAP_PX + value(one, INLINE_FIGURE_PX),
      ),
    ),
    value: (size) => Math.max(...readings.map((one) => value(one, size))),
    plated: readings.some(({ limits }) => limits !== null),
  }
}

/** Small multiples: one row per series, all on the clock below them. A name is
 *  never cut for the plot: its numbers go first, and then `mode.ts` picks a
 *  denser form. */
export function rowsLayout(size: ElementSize, rows: RowNeeds, scale: number): RowsLayout {
  const rowHeight = Math.floor((size.height - CLOCK_PX) / rows.count)
  const height = rowHeight - 2 * ROW_PADDING_PX
  const column = size.width >= 300 ? 104 : 84
  const name = NAME_LINE_PX + (rows.plated ? PLATE_LEAD_PX : 0)
  const under = (step: number) => name + step * FIGURE_LINE <= rowHeight - 4
  // The least figure under a name still leaves the plot more room than one
  // beside it does.
  const figure =
    [35, 26, 20, 16].find((step) => under(step) && rows.value(step) <= column) ??
    [16].find((step) => under(step) && rows.value(step) <= size.width * NAMES_SHARE) ??
    [INLINE_FIGURE_PX].find(under)
  const names = Math.ceil(
    Math.max(column, figure === undefined ? rows.inline : rows.value(figure)),
  )
  const left = names + 10
  const numbered = size.width - (TICK_OFFSET_PX + scale + TICK_END_PX)
  const numbers = height >= 26 && numbered - left >= PLOT_MIN.width
  return {
    rowHeight,
    names,
    plot: {
      top: ROW_PADDING_PX,
      left,
      right: Math.round(numbers ? numbered : size.width - POINTER_PX),
      height,
    },
    numbers,
    figure: figure ?? INLINE_FIGURE_PX,
    under: figure !== undefined,
  }
}

interface HeatLayout {
  plot: PlotBox
  rowHeight: number
  /** Every how many rows one is numbered. Zero for none. */
  numbered: number
  key: boolean
  clock: boolean
}

export const HEAT_KEY_PX = 46

/** One row of cells per series. */
export function heatLayout(size: ElementSize, rows: number): HeatLayout {
  const clock = size.height >= 100
  const key = size.width >= 260
  const rowHeight = Math.max(1, Math.floor((size.height - (clock ? CLOCK_PX : 0)) / rows))
  const labelled = size.width >= 180
  return {
    plot: {
      left: labelled ? 20 : 0,
      right: Math.round(size.width - (key ? HEAT_KEY_PX : 0)),
      height: rowHeight * rows,
    },
    rowHeight,
    numbered: !labelled ? 0 : rowHeight >= 13 ? 1 : rowHeight >= 7 ? 2 : 5,
    key,
    clock,
  }
}
