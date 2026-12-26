/** What a trend keeps in the box it has: its gutters, and which words fit. */

import type { ElementSize } from '@/hooks/useElementSize'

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

/** Under this the plot has no words at all. */
const isBare = ({ width, height }: ElementSize) => width < 180 || height < 64

export interface PlotLayout {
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
 *  its end. */
export function overlayLayout(size: ElementSize, scale: number, names: number): PlotLayout {
  const { numbers, clock, plot } = plotLayout(size, 0)
  if (!numbers) return { numbers, clock, plot: { ...plot, right: size.width } }
  return {
    numbers,
    clock,
    plot: {
      left: Math.round(scale + 8),
      right: Math.round(size.width - names - 12),
      height: plot.height,
    },
  }
}

export interface RowsLayout {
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
/** A value beside its name instead of under it. */
export const INLINE_FIGURE_PX = 14
/** Of the box, what the names and values may take. */
const NAMES_SHARE = 0.45

/** What the names and values of all rows need, in px: `value` the widest
 *  value at a size, `inline` the widest name and value beside each other. */
export interface RowNeeds {
  count: number
  inline: number
  value: (size: number) => number
}

/** Small multiples: one row per series, all on the clock below them. */
export function rowsLayout(size: ElementSize, rows: RowNeeds, scale: number): RowsLayout {
  const rowHeight = Math.floor((size.height - CLOCK_PX) / rows.count)
  const height = rowHeight - 2 * ROW_PADDING_PX
  const column = size.width >= 300 ? 104 : 84
  const numbers = height >= 26
  const figure = [35, 26, 20, 16].find(
    (step) => NAME_LINE_PX + step * FIGURE_LINE <= rowHeight - 4 && rows.value(step) <= column,
  )
  const names =
    figure !== undefined
      ? column
      : Math.round(Math.min(Math.max(column, rows.inline), size.width * NAMES_SHARE))
  return {
    rowHeight,
    names,
    plot: {
      top: ROW_PADDING_PX,
      left: names + 10,
      right: Math.round(size.width - (numbers ? TICK_OFFSET_PX + scale + TICK_END_PX : POINTER_PX)),
      height,
    },
    numbers,
    figure: figure ?? INLINE_FIGURE_PX,
    under: figure !== undefined,
  }
}

export interface HeatLayout {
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
