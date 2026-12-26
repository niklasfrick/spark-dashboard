import type { ElementSize } from '@/hooks/useElementSize'
import type { PanelDescription } from '@/lib/dashboard/descriptions'
import { isTrendForm, type PanelForm } from '@/lib/dashboard/forms'
import { overlaid, readingsFor, type SeriesReading } from '@/lib/dashboard/readings'
import { textWidth } from '@/components/charts/labels'
import { PLOT_MIN, rowNeeds, rowsLayout } from '@/components/charts/layout'
import { readingText, reservedWidth } from '../forms/figure'

/** How much a panel's own box lets it say (DESIGN.md, "Panel anatomy"). */
export type Density = 'small' | 'medium' | 'wide' | 'large'

/** An unmeasured box (jsdom, the frame before ResizeObserver fires) is medium,
 *  which keeps every part of a panel there is. */
export function panelDensity({ width, height }: ElementSize): Density {
  if (width <= 0 || height <= 0) return 'medium'
  if (width >= 560 && height >= 340) return 'large'
  if (width >= 400 && height >= 240) return 'wide'
  if (width < NARROW_PX || height < 150) return 'small'
  return 'medium'
}

/** Under this panel width a value goes below the title, and a plot of several
 *  series gives way to their names and values. */
export const NARROW_PX = 200

/** The panel frame in px, per density: what `GridPanel` draws, and what the
 *  body is known to have left before anything is drawn. */
export const FRAME = {
  small: { padY: 8, padX: 10, title: 18, titlePx: 13, subtitle: 0, figure: 28, gap: 5 },
  medium: { padY: 10, padX: 12, title: 18, titlePx: 14, subtitle: 16, figure: 36, gap: 10 },
  wide: { padY: 10, padX: 12, title: 18, titlePx: 15, subtitle: 16, figure: 48, gap: 10 },
  large: { padY: 14, padX: 16, title: 22, titlePx: 18, subtitle: 20, figure: 64, gap: 14 },
} as const satisfies Record<Density, Record<string, number>>

/** The height of one row of a table, and of the head above them. */
export const TABLE_ROW_PX = { small: 20, medium: 28, wide: 28, large: 40 } as const
export const TABLE_HEAD_PX = 20

/** What stands in a panel's header beside its title: nothing, the panel's one
 *  value, or a name and value for each line of the plot. */
export type HeaderFigures = 'none' | 'one' | 'each'

/** Between the title, the value and the buttons of one header. */
export const HEADER_GAP_PX = 10
/** The gear and the bin of edit mode: 24 px each, apart enough that aiming at
 *  one does not hit the other. A panel under 240 px wide has the gear alone,
 *  whose settings end in Remove panel, or the two would cut its title. */
export const CONTROL_PX = 24
export const CONTROLS_GAP_PX = 8
export const hasBin = ({ width }: ElementSize) => width <= 0 || width >= 240
export const controlsWidth = (box: ElementSize) =>
  hasBin(box) ? 2 * CONTROL_PX + CONTROLS_GAP_PX : CONTROL_PX
/** The state's icon before a small panel's title, and the sides of a plate. */
const STATE_ICON_PX = 19
const PLATE_PX = 14
/** The sizes of a header's one value, and the least beside the title. */
const FIGURE_STEPS = [64, 48, 36, 28, 24, 20]
const BESIDE_MIN_PX = { small: 20, medium: 28, wide: 28, large: 28 } as const

/** Where a header has its one value, and how large. */
interface HeaderFigure {
  px: number
  under: boolean
}

/** The largest value that leaves the title whole beside it, or null where none
 *  does. `reserved` is what else the row holds. */
export function besideFigure(
  title: string,
  reading: SeriesReading,
  box: ElementSize,
  least: number,
  reserved = 0,
): number | null {
  const density = panelDensity(box)
  const { figure, padX, titlePx } = FRAME[density]
  if (box.width <= 0) return figure
  const state = reading.limits ? PLATE_PX + (density === 'small' ? STATE_ICON_PX : 0) : 0
  const room =
    box.width -
    2 * padX -
    textWidth(title, false, titlePx) -
    HEADER_GAP_PX -
    state -
    reserved
  return (
    FIGURE_STEPS.find(
      (px) => px <= figure && px >= least && reservedWidth(reading, px) <= room,
    ) ?? null
  )
}

/** A value steps down before it cuts the title, and then goes below it. */
export function headerFigure(title: string, reading: SeriesReading, box: ElementSize): HeaderFigure {
  const density = panelDensity(box)
  const { figure } = FRAME[density]
  if (box.width > 0 && box.width < NARROW_PX) return { px: figure, under: true }
  const beside = besideFigure(title, reading, box, BESIDE_MIN_PX[density])
  if (beside !== null) return { px: beside, under: false }
  // A low panel has no more height for it.
  return { px: density === 'small' ? SMALL_FIGURES_PX : figure, under: true }
}

/** Where several header figures stand beside the title rather than under it. */
export const FIGURES_BESIDE_PX = 560
/** Several figures in one header, against the ladder's step for one. */
const EACH_SHARE = 0.72
/** Above each of several figures, its line key and name; in a small panel the
 *  three share one line. */
const KEY_LINE_PX = 16
export const SMALL_FIGURES_PX = 20

/** The size of one of several figures in a header, at most and at least. */
export function eachFigurePx(density: Density): number {
  return density === 'small' ? 18 : Math.round(FRAME[density].figure * EACH_SHARE)
}
export const EACH_MIN_PX = 16

/** Between two of several figures. */
export const FIGURES_GAP_PX = 18
/** A line key with its margin, and the gap from a name to its value, where they
 *  share a line. */
const KEY_PX = 26

/** Several figures in one header say a unit they share once, after the last. */
export function saysUnit(readings: readonly SeriesReading[], i: number): boolean {
  const unit = (reading: SeriesReading) => readingText(reading).unit
  return i === readings.length - 1 || readings.some((other) => unit(other) !== unit(readings[0]))
}

/** The width each of several header figures of this size takes at its longest. */
export function eachWidths(readings: readonly SeriesReading[], px: number): number[] {
  return readings.map((reading, i) => reservedWidth(reading, px, saysUnit(readings, i) ? 0.36 : 0))
}

/** Whether a header has room for a figure of every reading. */
function eachFits(readings: readonly SeriesReading[], width: number, small: boolean): boolean {
  const names = small ? readings.map(({ label }) => KEY_PX + textWidth(label)) : []
  const needs = [...eachWidths(readings, small ? eachFigurePx('small') : EACH_MIN_PX), ...names]
  return needs.reduce((sum, need) => sum + need, FIGURES_GAP_PX * (readings.length - 1)) <= width
}

/** The box a panel's header leaves to what it draws. `figure` is the place of
 *  its one value. Unmeasured stays so. */
export function bodyBox(
  box: ElementSize,
  figures: HeaderFigures,
  figure: HeaderFigure | null = null,
): ElementSize {
  if (box.width <= 0 || box.height <= 0) return { width: 0, height: 0 }
  const density = panelDensity(box)
  const frame = FRAME[density]
  const titles = frame.title + frame.subtitle

  let header = titles
  if (figure) {
    const { px, under } = figure
    header = under ? titles + (density === 'small' ? 2 : 6) + px : Math.max(titles, px)
  } else if (figures === 'each') {
    if (density === 'small') header = titles + 2 + SMALL_FIGURES_PX
    else {
      const each = KEY_LINE_PX + eachFigurePx(density)
      header = box.width >= FIGURES_BESIDE_PX ? Math.max(titles, each) : titles + 6 + each
    }
  }
  return {
    width: Math.max(1, box.width - 2 * frame.padX),
    height: Math.max(1, box.height - 2 * frame.padY - header - frame.gap),
  }
}

/** A form as a panel draws it in its box. */
export interface Drawn {
  form: PanelForm
  density: Density
  figures: HeaderFigures
  /** The readings those are of. */
  headed: readonly SeriesReading[]
  /** The place of its one value, where it has one. */
  figure: HeaderFigure | null
  /** The operator's form, when neither the box nor the data could hold it.
   *  Null when it is drawn as chosen, and under automatic. */
  insteadOf: PanelForm | null
  /** Which of the two it was. */
  lacks: 'room' | 'data' | null
  /** How many series that was to draw, where the box would hold one of them
   *  alone. Null where fewer would not help, or cannot be picked. */
  crowd: number | null
  /** The totals that stand in a line under the form, which has no place for
   *  them: `COUNTS_PX` of the box. */
  counts: readonly SeriesReading[]
}

/** The line of totals under a form, and the space over it. */
export const COUNTS_PX = 28
/** The panel height from which a form can spare it. */
const COUNTS_FROM_PX = 200

/**
 * What a panel draws in its box: the operator's form, or the one recommended
 * for its type, by the same rules. A form the box cannot hold, or the data
 * cannot fill, gives way to a denser one of the same values, and comes back
 * when the box grows. Its title has a part in it: a long one sends the value
 * below it.
 */
export function drawnForm(
  title: string,
  chosen: PanelForm | undefined,
  description: PanelDescription,
  readings: readonly SeriesReading[],
  box: ElementSize,
): Drawn {
  const family = description.source === 'host' && description.family !== undefined
  let form = chosen ?? description.auto
  const fits = (form: PanelForm, readings: readonly SeriesReading[], box: ElementSize) =>
    formFits(title, form, readings, box)
  while (!fits(form, readings, box)) {
    const denser = denserForm(form, readings, family)
    if (denser === null) break
    form = denser
  }
  const insteadOf = chosen !== undefined && chosen !== form ? chosen : null
  const lacks = insteadOf && (fits(insteadOf, readings, ANY_ROOM) ? 'room' : 'data')
  const asked = insteadOf ? readingsFor(insteadOf, readings) : []
  return {
    form,
    density: panelDensity(box),
    ...headerOf(title, form, readings, box),
    insteadOf,
    lacks,
    crowd:
      insteadOf && !family && lacks === 'room' && asked.every((one) => fits(insteadOf, [one], box))
        ? asked.length
        : null,
    counts: countsUnder(form, readings, box, (spared) => fits(form, readings, spared)),
  }
}

/** What is read only as a current value and has no scale: a trend and a gauge
 *  cannot draw it, so it is written under them. */
function countsUnder(
  form: PanelForm,
  readings: readonly SeriesReading[],
  box: ElementSize,
  fits: (box: ElementSize) => boolean,
): readonly SeriesReading[] {
  if (!isTrendForm(form) && form !== 'gauge' && form !== 'level') return []
  if (panelDensity(box) === 'small') return []
  const { height } = box
  const spared = { ...box, height: height - COUNTS_PX }
  if (height > 0 && (height < COUNTS_FROM_PX || !fits(spared))) return []
  return readings.filter(({ charted, max }) => !charted && max === null)
}

/** An unmeasured box, which every form with something to draw fits. */
const ANY_ROOM: ElementSize = { width: 0, height: 0 }

/** What a form gives way to. Null for the ones that hold in any box: a figure
 *  shrinks, cells lose their labels and a table scrolls. */
function denserForm(
  form: PanelForm,
  readings: readonly SeriesReading[],
  family: boolean,
): PanelForm | null {
  switch (form) {
    case 'gauge':
      return 'level'
    case 'stacked':
      return 'area'
    case 'heatmap':
      return 'cells'
    case 'cells':
    case 'table':
      return null
    case 'figure':
      return readings.length > 1 ? 'table' : null
    case 'level':
      if (family) return 'cells'
      break
    case 'line':
    case 'area':
    case 'columns':
  }
  return readings.length > 1 ? 'table' : 'figure'
}

function headerFigures(
  form: PanelForm,
  readings: readonly SeriesReading[],
  box: ElementSize,
): HeaderFigures {
  const drawn = readingsFor(form, readings)
  switch (form) {
    case 'heatmap':
    case 'cells':
      return 'one'
    case 'stacked':
      return readings.some(({ headline }) => headline) ? 'one' : 'each'
    case 'line':
    case 'area':
    case 'columns':
      if (drawn.length === 1) return 'one'
      return overlaid(form, drawn) ? 'each' : 'none'
    case 'level':
      // In a low, wide panel the value would take the scale's height.
      return drawn.length === 1 && box.width >= NARROW_PX && panelDensity(box) === 'small'
        ? 'one'
        : 'none'
    case 'figure':
    case 'gauge':
    case 'table':
      return 'none'
  }
}

/** What a form leaves to the header. */
function headerOf(
  title: string,
  form: PanelForm,
  readings: readonly SeriesReading[],
  box: ElementSize,
): Pick<Drawn, 'figures' | 'headed' | 'figure'> {
  const figures = headerFigures(form, readings, box)
  const drawn = readingsFor(form, readings)
  if (figures !== 'one' || drawn.length === 0) return { figures, headed: drawn, figure: null }
  const one = spokesman(form, drawn, readings)
  return { figures, headed: [one], figure: headerFigure(title, one, box) }
}

/** The reading the header has where it has one: the busiest of many alike, the
 *  sum of a stack, or the only one. */
function spokesman(
  form: PanelForm,
  drawn: readonly SeriesReading[],
  readings: readonly SeriesReading[],
): SeriesReading {
  if (form === 'stacked') return readings.find(({ headline }) => headline) ?? drawn[0]
  const value = ({ now }: SeriesReading) => (now.state === 'value' ? now.value : -Infinity)
  return drawn.reduce((most, reading) => (value(reading) > value(most) ? reading : most))
}

/** The clock under a plot. */
const CLOCK_PX = 18
/** A row of small multiples: its name over its value. */
const ROW_MIN_PX = 28
/** A core in a heatmap. */
const HEAT_ROW_MIN_PX = 4
const HEAT_MIN_WIDTH_PX = 180

/** The smallest cell each value form can hold several of itself in. */
export const CELL_MIN = {
  /** A name over a 28 px value. */
  figure: { width: 92, height: 48 },
  /** A half arc with 20 px digits and their plate in it, under its name. */
  gauge: { width: 112, height: 76 },
  /** Name, scale and value side by side; the narrow one has the scale below. */
  level: { width: 220, height: 22 },
  narrowLevel: { width: 110, height: 40 },
} as const

/** The least one gauge needs, and one level: its value over its scale. */
const GAUGE_MIN = { width: 84, height: 44 }
const LEVEL_MIN_PX = 58
/** A level's pointer and the thinnest bar under it. */
const LEVEL_BAR_MIN_PX = 22

function formFits(
  title: string,
  form: PanelForm,
  readings: readonly SeriesReading[],
  box: ElementSize,
): boolean {
  const drawn = readingsFor(form, readings)
  // One part of a whole is an area; nothing to draw is no form at all.
  if (drawn.length < (form === 'stacked' ? 2 : 1)) return false
  if (box.width <= 0 || box.height <= 0) return true

  const { figures, figure } = headerOf(title, form, readings, box)
  const { width, height } = bodyBox(box, figures, figure)
  const several = drawn.length > 1

  switch (form) {
    case 'cells':
    case 'table':
      return true
    case 'figure':
      return !several || cellGrid(drawn.length, { width, height }, CELL_MIN.figure) !== null
    case 'gauge':
      return several
        ? cellGrid(drawn.length, { width, height }, CELL_MIN.gauge) !== null
        : width >= GAUGE_MIN.width && height >= GAUGE_MIN.height
    case 'level':
      if (several) {
        const grid = levelGrid(drawn.length, { width, height })
        // Side by side over the scale, a name and a value need the width of both.
        return grid !== null && (!grid.narrow || width >= narrowLevelWidth(drawn))
      }
      return height >= (figures === 'one' ? LEVEL_BAR_MIN_PX : LEVEL_MIN_PX)
    case 'heatmap': {
      const plot = height - (height >= 100 ? CLOCK_PX : 0)
      return width >= HEAT_MIN_WIDTH_PX && plot / drawn.length >= HEAT_ROW_MIN_PX
    }
    case 'line':
    case 'area':
    case 'columns':
    case 'stacked':
      if (figures !== 'one' && box.width < NARROW_PX) return false
      if (figures === 'each' && !eachFits(drawn, width, panelDensity(box) === 'small')) return false
      return figures === 'none'
        ? (height - CLOCK_PX) / drawn.length >= ROW_MIN_PX &&
            rowsPlotWidth(drawn, { width, height }) >= PLOT_MIN.width
        : width >= PLOT_MIN.width && height >= PLOT_MIN.height
  }
}

/** What the whole names and values of small multiples leave to their plots. */
function rowsPlotWidth(readings: readonly SeriesReading[], size: ElementSize): number {
  const { left, right } = rowsLayout(size, rowNeeds(readings), 0).plot
  return right - left
}

/** The size of a value over its scale in a narrow level. */
export const NARROW_LEVEL_FIGURE_PX = 14

function narrowLevelWidth(readings: readonly SeriesReading[]): number {
  const widest = (width: (reading: SeriesReading) => number) => Math.max(...readings.map(width))
  // The plate of a state and the gap beside it.
  return (
    widest(({ label }) => textWidth(label)) +
    widest((reading) => reservedWidth(reading, NARROW_LEVEL_FIGURE_PX)) +
    22
  )
}

/** How a value form lays several of itself out. */
interface CellGrid {
  columns: number
  rows: number
}

/** The grid that gives each of `count` cells the most room at `min`'s shape,
 *  or null where none gives every cell `min`. One row in an unmeasured box. */
export function cellGrid(count: number, box: ElementSize, min: ElementSize): CellGrid | null {
  if (box.width <= 0 || box.height <= 0) return { columns: count, rows: 1 }
  let best: CellGrid | null = null
  let most = 1
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns)
    const room = Math.min(box.width / columns / min.width, box.height / rows / min.height)
    if (room >= most && (best === null || room > most)) {
      best = { columns, rows }
      most = room
    }
  }
  return best
}

/** Levels in as few columns as the height allows, so their scales are as long
 *  as they can be and line up to be compared. */
export function levelGrid(
  count: number,
  box: ElementSize,
): (CellGrid & { narrow: boolean }) | null {
  if (box.width <= 0 || box.height <= 0) return { columns: 1, rows: count, narrow: false }
  const narrow = box.width < CELL_MIN.level.width
  const min = narrow ? CELL_MIN.narrowLevel : CELL_MIN.level
  for (let columns = 1; columns === 1 || box.width / columns >= min.width; columns++) {
    const rows = Math.ceil(count / columns)
    if (box.height / rows >= min.height) return { columns, rows, narrow }
    if (columns >= count) break
  }
  return null
}
