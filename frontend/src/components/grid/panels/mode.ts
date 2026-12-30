import type { ElementSize } from '@/hooks/useElementSize'
import type { PanelDescription } from '@/lib/dashboard/descriptions'
import { isTrendForm, type PanelForm } from '@/lib/dashboard/forms'
import { overlaid, readingsFor, type SeriesReading } from '@/lib/dashboard/readings'
import { textWidth } from '@/components/charts/labels'
import { PLOT_MIN, WORDS_FROM, rowNeeds, rowsLayout } from '@/components/charts/layout'
import { formatLimit } from '@/lib/dashboard/limits'
import { changesUnit, longestDetail, reservedWidth, wordsWidth } from '../forms/figure'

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

/** A panel two rows of the grid high, at 1280 x 800 or on a phone, which has
 *  room for its facts or for a list. */
export const isShort = (height: number) => height > 0 && height < 240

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
 *  value, or a name and value for each line of the plot, side by side or in a
 *  row each under the title. */
export type HeaderFigures = 'none' | 'one' | 'each' | 'rows'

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
/** On a phone each is as large as a thumb needs, and two more before them move
 *  the panel up and down. They fill the panel's corner, padding and all. Under
 *  410 px the bin goes, or the value of a panel such as Memory would. */
export const THUMB_PX = 44
export const hasThumbBin = ({ width }: ElementSize) => width <= 0 || width >= 410
export const thumbControlsWidth = (box: ElementSize) =>
  (hasThumbBin(box) ? 4 : 3) * THUMB_PX - FRAME[panelDensity(box)].padX
/** The state's icon after a small panel's title, and the sides of a plate. */
const STATE_ICON_PX = 19
export const PLATE_PX = 14
/** The size of the line under the title. */
export const subtitlePx = (density: Density) => (density === 'large' ? 14 : 12)
/** The icon of a state on that line, with its gap. */
export const SUBTITLE_ICON_PX = 21
/** The least that shows of a source's name before the detail after it. */
const SOURCE_MIN_PX = 24
/** The sizes of a header's one value, and the least beside the title. */
const FIGURE_STEPS = [64, 48, 36, 28, 24, 20, 16, 14]
const BESIDE_MIN_PX = { small: 20, medium: 28, wide: 28, large: 28 } as const

/** Where a header has its one value, and how large. */
interface HeaderFigure {
  px: number
  under: boolean
  /** Only its number fits. */
  unitless?: boolean
}

/** What the line under a title has to say whole, whatever the state: that a
 *  limit is crossed, or what the value is out of. */
function subtitleWidth({ limits, unit, detail }: SeriesReading, density: Density): number {
  if (density === 'small') return 0
  const wide = (text: string) => textWidth(text, false, subtitlePx(density))
  return Math.max(
    limits ? SUBTITLE_ICON_PX + wide(`Above ${formatLimit(limits.warning, unit)}`) : 0,
    detail ? SOURCE_MIN_PX + wide(`, ${longestDetail(detail)}`) : 0,
  )
}

/** The largest value that leaves the title and the line under it whole beside
 *  it, or null where none does. `reserved` is what else the row holds. */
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
    Math.max(textWidth(title, false, titlePx), subtitleWidth(reading, density)) -
    HEADER_GAP_PX -
    state -
    reserved
  return (
    FIGURE_STEPS.find(
      (px) => px <= figure && px >= least && reservedWidth(reading, px) <= room,
    ) ?? null
  )
}

/** A value steps down before it cuts the title, and then goes below it, where
 *  its unit goes before it leaves the panel. `actions` is the width of the
 *  panel's own controls, which a small one does not show. */
export function headerFigure(
  title: string,
  reading: SeriesReading,
  box: ElementSize,
  actions = 0,
): HeaderFigure {
  const density = panelDensity(box)
  const { figure, padX } = FRAME[density]
  const narrow = box.width > 0 && box.width < NARROW_PX
  const taken = actions > 0 && density !== 'small' ? actions + HEADER_GAP_PX : 0
  const beside = narrow ? null : besideFigure(title, reading, box, BESIDE_MIN_PX[density], taken)
  if (beside !== null) return { px: beside, under: false }

  // A low panel has no more height for it.
  const most = density === 'small' && !narrow ? SMALL_FIGURES_PX : figure
  const largest = (unitShare?: number) =>
    FIGURE_STEPS.find(
      (px) => px <= most && reservedWidth(reading, px, unitShare) <= box.width - 2 * padX,
    )
  const whole = largest()
  if (whole !== undefined || changesUnit(reading)) return { px: whole ?? 14, under: true }
  return { px: largest(0) ?? 14, under: true, unitless: true }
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
const EACH_UNIT_PX = 12

/** Between two of several figures. */
export const FIGURES_GAP_PX = 18
/** The mark of a series beside its name, and from one to the other. */
export const SERIES_KEY_PX = 14
export const SERIES_KEY_GAP_PX = 6
/** A mark with its margin, and the gap from a name to its value, where they
 *  share a line. */
const KEY_PX = SERIES_KEY_PX + 2 * SERIES_KEY_GAP_PX

/** Several figures in one header say their unit once, after the last, unless
 *  each can have another. */
export function saysUnit(readings: readonly SeriesReading[], i: number): boolean {
  return i === readings.length - 1 || readings.some(changesUnit)
}

/** The width each of several header figures of this size takes at its longest,
 *  under its name or, in a small panel, after it. */
export function eachWidths(
  readings: readonly SeriesReading[],
  px: number,
  small = false,
): number[] {
  return readings.map((reading, i) => {
    const value = reservedWidth(reading, px, saysUnit(readings, i) ? EACH_UNIT_PX / px : 0)
    const name = Math.ceil(KEY_PX + textWidth(reading.label))
    return small ? name + value : Math.max(name, value)
  })
}

/** Where they do not fit side by side, each has a row: key, name and value. */
export const FIGURE_ROW_PX = 19
const ROW_FIGURE_STEPS = [16, 14]
const ROW_GAP_PX = 10

/** The size of the values in those rows, which leaves every name whole, or null
 *  where none does. */
export function rowFigurePx(readings: readonly SeriesReading[], width: number): number | null {
  const words = SERIES_KEY_PX + SERIES_KEY_GAP_PX + ROW_GAP_PX
  return (
    ROW_FIGURE_STEPS.find((px) =>
      readings.every(
        (reading) => words + textWidth(reading.label) + reservedWidth(reading, px) <= width,
      ),
    ) ?? null
  )
}

/** Whether a header has room for a figure of every reading side by side. */
function eachFits(readings: readonly SeriesReading[], width: number, small: boolean): boolean {
  const needs = eachWidths(readings, small ? eachFigurePx('small') : EACH_MIN_PX, small)
  return needs.reduce((sum, need) => sum + need, FIGURES_GAP_PX * (readings.length - 1)) <= width
}

/** The box a panel's header leaves to what it draws. `figure` is the place of
 *  its one value, `count` how many it has. Unmeasured stays so. */
export function bodyBox(
  box: ElementSize,
  figures: HeaderFigures,
  figure: HeaderFigure | null = null,
  count = 0,
): ElementSize {
  if (box.width <= 0 || box.height <= 0) return { width: 0, height: 0 }
  const density = panelDensity(box)
  const frame = FRAME[density]
  const titles = frame.title + frame.subtitle

  let header = titles
  if (figure) {
    const { px, under } = figure
    header = under ? titles + (density === 'small' ? 2 : 6) + px : Math.max(titles, px)
  } else if (figures === 'rows') {
    header = titles + 6 + count * FIGURE_ROW_PX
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
/** The panel height from which a form can spare it. A host's panel does at any
 *  height: at this one the default page would have no swap and no memory pressure
 *  on a laptop. */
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
  /** The width of the controls its header has. */
  actions = 0,
): Drawn {
  const family = description.source === 'host' && description.family !== undefined
  let form = chosen ?? description.auto
  const fits = (form: PanelForm, readings: readonly SeriesReading[], box: ElementSize, spared = 0) =>
    formFits(title, form, readings, box, actions, spared)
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
    ...headerOf(title, form, readings, box, actions),
    insteadOf,
    lacks,
    crowd:
      insteadOf && !family && lacks === 'room' && asked.every((one) => fits(insteadOf, [one], box))
        ? asked.length
        : null,
    counts: countsUnder(form, description, readings, box, fits(form, readings, box, COUNTS_PX)),
  }
}

/** What is read only as a current value and has no scale: a trend and a gauge
 *  cannot draw it, so it is written under them. */
function countsUnder(
  form: PanelForm,
  { source }: PanelDescription,
  readings: readonly SeriesReading[],
  box: ElementSize,
  fits: boolean,
): readonly SeriesReading[] {
  if (!isTrendForm(form) && form !== 'gauge' && form !== 'level') return []
  if (panelDensity(box) === 'small') return []
  if (!fits || (source !== 'host' && box.height > 0 && box.height < COUNTS_FROM_PX)) return []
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
  const eachOrRows = () => {
    const density = panelDensity(box)
    const width = box.width - 2 * FRAME[density].padX
    // A small panel has no height for rows.
    const beside = box.width <= 0 || density === 'small' || eachFits(drawn, width, false)
    return beside ? 'each' : 'rows'
  }
  switch (form) {
    case 'heatmap':
    case 'cells':
      return 'one'
    case 'stacked':
      return readings.some(({ headline }) => headline) ? 'one' : eachOrRows()
    case 'line':
    case 'area':
    case 'columns':
      if (drawn.length === 1) return 'one'
      return overlaid(form, drawn) ? eachOrRows() : 'none'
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
  actions: number,
): Pick<Drawn, 'figures' | 'headed' | 'figure'> {
  const figures = headerFigures(form, readings, box)
  const drawn = readingsFor(form, readings)
  if (figures !== 'one' || drawn.length === 0) return { figures, headed: drawn, figure: null }
  const one = spokesman(form, drawn, readings)
  return { figures, headed: [one], figure: headerFigure(title, one, box, actions) }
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
const CELL_MIN = {
  /** A name over a 28 px value. */
  figure: { width: 92, height: 48 },
  /** A half arc with 20 px digits and their plate in it, under its name. */
  gauge: { width: 112, height: 76 },
} as const
/** Between two figures, so that the plate of one stays clear of the next. */
export const FIGURE_CELL_GAP_PX = 12
/** The least of several figures. */
export const FIGURES_MIN_PX = 20
/** The sides of a gauge's name. */
const GAUGE_NAME_PAD_PX = 8

/** The cells of several figures, each as wide as its name and its value. Null
 *  where the box has no room for them. */
export function figureGrid(readings: readonly SeriesReading[], size: ElementSize): CellGrid | null {
  const needs = readings.map((reading) =>
    Math.max(
      textWidth(reading.label),
      reservedWidth(reading, FIGURES_MIN_PX) + (reading.limits ? PLATE_PX : 0),
    ),
  )
  return cellGrid(readings.length, size, CELL_MIN.figure, Math.max(...needs) + FIGURE_CELL_GAP_PX)
}

/** The same of several gauges, whose values are inside their arcs. */
export function gaugeGrid(readings: readonly SeriesReading[], size: ElementSize): CellGrid | null {
  const names = Math.max(...readings.map(({ label }) => textWidth(label)))
  return cellGrid(readings.length, size, CELL_MIN.gauge, names + GAUGE_NAME_PAD_PX)
}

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
  actions: number,
  /** The height of the body that something else takes. */
  spared: number,
): boolean {
  const drawn = readingsFor(form, readings)
  // One part of a whole is an area; nothing to draw is no form at all.
  if (drawn.length < (form === 'stacked' ? 2 : 1)) return false
  if (box.width <= 0 || box.height <= 0) return true

  const { figures, headed, figure } = headerOf(title, form, readings, box, actions)
  const body = bodyBox(box, figures, figure, headed.length)
  const width = body.width
  const height = body.height - spared
  const several = drawn.length > 1

  switch (form) {
    case 'cells':
    case 'table':
      return true
    case 'figure':
      return !several || figureGrid(drawn, { width, height }) !== null
    case 'gauge':
      return several
        ? gaugeGrid(drawn, { width, height }) !== null
        : width >= GAUGE_MIN.width && height >= GAUGE_MIN.height
    case 'level':
      if (several) return levelsLayout(drawn, { width, height }, box) !== null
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
      // Rows take their height from the plot, which has to keep its scale.
      if (figures === 'rows') return rowFigurePx(drawn, width) !== null && height >= WORDS_FROM.height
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

/** How a value form lays several of itself out. */
interface CellGrid {
  columns: number
  rows: number
}

/** The grid that gives each of `count` cells the most room at `min`'s shape,
 *  or null where none gives every cell `min` and a width of `least`. One row in
 *  an unmeasured box. */
export function cellGrid(
  count: number,
  box: ElementSize,
  min: ElementSize,
  least = 0,
): CellGrid | null {
  if (box.width <= 0 || box.height <= 0) return { columns: count, rows: 1 }
  let best: CellGrid | null = null
  let most = 1
  for (let columns = 1; columns <= count && box.width / columns >= least; columns++) {
    const rows = Math.ceil(count / columns)
    const room = Math.min(box.width / columns / min.width, box.height / rows / min.height)
    if (room >= most && (best === null || room > most)) {
      best = { columns, rows }
      most = room
    }
  }
  return best
}

/** Several levels: name, scale and value side by side, or in a narrow box the
 *  scale below the other two. */
export interface LevelsLayout extends CellGrid {
  narrow: boolean
  /** The box of one level. */
  width: number
  height: number
  figure: number
  /** The columns of a level that has them side by side. */
  names: number
  values: number
  scale: number
}

/** Between two columns of levels, and between the parts of one. */
export const LEVELS_GUTTER_PX = 16
export const LEVEL_GAP_PX = 10
/** The least row that has its parts side by side, and one with its scale below:
 *  its words, the pointer, the bar, and air to the next. */
const LEVEL_ROW_MIN_PX = 22
const NARROW_LEVEL_ROW_MIN_PX = 48
const LEVEL_SCALE_MIN_PX = 60
/** A shorter scale goes below, where there is room. */
const LEVEL_SCALE_GOOD_PX = 96

/** Levels in as few columns as the height allows, so their scales are as long
 *  as they can be and line up to be compared. Null where no word fits whole. */
export function levelsLayout(
  readings: readonly SeriesReading[],
  size: ElementSize,
  panel: ElementSize,
): LevelsLayout | null {
  const count = readings.length
  const large = panelDensity(panel) === 'large'
  const widest = (width: (reading: SeriesReading) => number) => Math.max(...readings.map(width))
  const names = Math.ceil(widest(({ label }) => textWidth(label)))
  for (const least of [LEVEL_SCALE_GOOD_PX, null, LEVEL_SCALE_MIN_PX]) {
    const narrow = least === null
    for (let columns = 1; columns <= count; columns++) {
      const rows = Math.ceil(count / columns)
      const height = Math.floor(size.height / rows)
      if (height < (narrow ? NARROW_LEVEL_ROW_MIN_PX : LEVEL_ROW_MIN_PX)) continue
      const width = Math.floor((size.width - LEVELS_GUTTER_PX * (columns - 1)) / columns)
      const figure = narrow || height < 28 ? 14 : height >= 40 && large ? 28 : 20
      const values = widest((reading) =>
        narrow || reading.now.state !== 'not-reported'
          ? reservedWidth(reading, figure) + (reading.limits ? PLATE_PX : 0)
          : 0,
      )
      const scale = narrow ? width : width - names - values - 2 * LEVEL_GAP_PX
      const words = names + LEVEL_GAP_PX + widest(wordsWidth)
      const fits = narrow
        ? names + LEVEL_GAP_PX + values <= width && words <= width
        : scale >= least && words <= width
      // More columns are only narrower.
      if (!fits) break
      return { columns, rows, narrow, width, height, figure, names, values, scale }
    }
  }
  return null
}
