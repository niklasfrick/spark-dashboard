import type { ElementSize } from '@/hooks/useElementSize'
import type { PanelDescription } from '@/lib/dashboard/descriptions'
import type { PanelForm } from '@/lib/dashboard/forms'
import { overlaid, readingsFor, type SeriesReading } from '@/lib/dashboard/readings'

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
  small: { padY: 8, padX: 10, title: 18, subtitle: 0, figure: 28, gap: 5 },
  medium: { padY: 10, padX: 12, title: 18, subtitle: 16, figure: 36, gap: 10 },
  wide: { padY: 10, padX: 12, title: 18, subtitle: 16, figure: 48, gap: 10 },
  large: { padY: 14, padX: 16, title: 22, subtitle: 20, figure: 64, gap: 14 },
} as const satisfies Record<Density, Record<string, number>>

/** The height of one row of a table, and of the head above them. */
export const TABLE_ROW_PX = { small: 20, medium: 28, wide: 28, large: 40 } as const
export const TABLE_HEAD_PX = 20

/** What stands in a panel's header beside its title: nothing, the panel's one
 *  value, or a name and value for each line of the plot. */
export type HeaderFigures = 'none' | 'one' | 'each'

/** Where several header figures stand beside the title rather than under it. */
export const FIGURES_BESIDE_PX = 560
/** Several figures in one header, against the ladder's step for one. */
const EACH_SHARE = 0.72
/** Above each of several figures, its line key and name; in a small panel the
 *  three share one line. */
const KEY_LINE_PX = 16
export const SMALL_FIGURES_PX = 20

/** The size of one of several figures in a header. */
export function eachFigurePx(density: Density): number {
  return density === 'small' ? 18 : Math.round(FRAME[density].figure * EACH_SHARE)
}

/** The box a panel's header leaves to what it draws. Unmeasured stays so. */
export function bodyBox(box: ElementSize, figures: HeaderFigures): ElementSize {
  if (box.width <= 0 || box.height <= 0) return { width: 0, height: 0 }
  const density = panelDensity(box)
  const frame = FRAME[density]
  const titles = frame.title + frame.subtitle

  let header = titles
  if (figures === 'one') {
    header = box.width < NARROW_PX ? titles + 2 + frame.figure : Math.max(titles, frame.figure)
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
  /** The operator's form, when neither the box nor the data could hold it.
   *  Null when it is drawn as chosen, and under automatic. */
  insteadOf: PanelForm | null
}

/**
 * What a panel draws in its box: the operator's form, or the one recommended
 * for its type, by the same rules. A form the box cannot hold, or the data
 * cannot fill, gives way to a denser one of the same values, and comes back
 * when the box grows.
 */
export function drawnForm(
  chosen: PanelForm | undefined,
  description: PanelDescription,
  readings: readonly SeriesReading[],
  box: ElementSize,
): Drawn {
  const family = description.source === 'host' && description.family !== undefined
  let form = chosen ?? description.auto
  while (!fits(form, readings, box)) {
    const denser = denserForm(form, readings, family)
    if (denser === null) break
    form = denser
  }
  return {
    form,
    density: panelDensity(box),
    figures: headerFigures(form, readings, box),
    insteadOf: chosen !== undefined && chosen !== form ? chosen : null,
  }
}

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

/** The clock under a plot. */
const CLOCK_PX = 18
/** The least a plot can be and still show a shape. */
const PLOT_MIN = { width: 60, height: 24 }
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

function fits(form: PanelForm, readings: readonly SeriesReading[], box: ElementSize): boolean {
  const drawn = readingsFor(form, readings)
  // One part of a whole is an area; nothing to draw is no form at all.
  if (drawn.length < (form === 'stacked' ? 2 : 1)) return false
  if (box.width <= 0 || box.height <= 0) return true

  const figures = headerFigures(form, readings, box)
  const { width, height } = bodyBox(box, figures)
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
      if (several) return levelGrid(drawn.length, { width, height }) !== null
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
      return figures === 'none'
        ? (height - CLOCK_PX) / drawn.length >= ROW_MIN_PX
        : width >= PLOT_MIN.width && height >= PLOT_MIN.height
  }
}

/** How a value form lays several of itself out. */
export interface CellGrid {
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

/**
 * How a hardware panel renders inside its own measured box.
 *
 * The pre-grid dashboard sized every card by one global heuristic — grid height
 * divided by the card count. On the grid each panel adapts to nothing but its
 * own content box:
 *
 *   - `full`    — gauge (or headline value) beside a trend chart.
 *   - `chart`   — the chart alone; the box is too narrow for a gauge column.
 *   - `compact` — the current value as a horizontal bar or rate row; the box is
 *                 too short for a chart to be legible.
 */
export type HardwarePanelMode = 'full' | 'chart' | 'compact'

/** Below this content height (px) a chart is illegible; show the value alone. */
const COMPACT_BELOW_PX = 96

/** Below this content width (px) the gauge column would starve the chart. */
const NARROW_BELOW_PX = 168

/**
 * Pick the mode for a measured content box. A zero dimension means "not
 * measured yet" (jsdom, or the first frame before ResizeObserver fires); the
 * contract of `useElementSize` is to fall back to the richest layout then.
 */
export function hardwarePanelMode({ width, height }: ElementSize): HardwarePanelMode {
  if (height > 0 && height < COMPACT_BELOW_PX) return 'compact'
  if (width > 0 && width < NARROW_BELOW_PX) return 'chart'
  return 'full'
}

/**
 * How an engine panel renders inside its own measured box.
 *
 *   - `full`  — the tile values with their trend chart underneath.
 *   - `tiles` — the values alone; the box has no room left for a chart once the
 *               tiles have taken what they need.
 *
 * Engine tiles are read, not glanced at — several labelled numbers rather than
 * one gauge — so they claim their height first and the chart takes what is left.
 */
export type EnginePanelMode = 'full' | 'tiles'

/**
 * Below this content height (px) the tiles leave too little for a chart to say
 * anything. Deliberately higher than the hardware panels' threshold: those give
 * their chart the whole box beside a gauge, while here it shares the box with
 * two or three rows of values.
 */
const TILES_ONLY_BELOW_PX = 200

/** Pick the mode for a measured content box, on the same unmeasured-means-
 *  richest terms as `hardwarePanelMode`. */
export function enginePanelMode({ height }: ElementSize): EnginePanelMode {
  return height > 0 && height < TILES_ONLY_BELOW_PX ? 'tiles' : 'full'
}

/**
 * What one tile row costs, in ems of the base: the label line, the gap under
 * it, the value line, and the gap to the next row. Everything inside a tile is
 * sized in `em`, so this ratio holds at every scale.
 */
const ROW_EM = 3.2

/** In `full` mode the chart shares the box, so the tiles size to this much of
 *  it rather than to all of it. */
const TILES_SHARE = 0.55

/** The identity row above the tiles: fixed-size chrome, not part of the scale. */
const LABEL_ROW_PX = 16

/** Width the tile block wants, in ems of the base — two columns of a value and
 *  its unit, with room for the longest label above them. Below this the base
 *  comes off the width instead of the height, so a tall sliver of a panel does
 *  not render numbers wider than itself. */
const WIDTH_EM = 20

/**
 * The size range for the base, which everything in a tile is an em of. The two
 * ends are set by the value — the headline number at 1.7em, the thing an
 * operator actually reads across the room — with the label above it at 0.8em
 * coming along for the ride:
 *
 *   - 10px  → a 17px value, 8px label. The floor is what a 1×2 cell can hold
 *             two rows of; higher and the panels that only just fit today start
 *             clipping a row, which costs a whole value rather than some of its
 *             stroke weight.
 *   - 18px  → a 31px value, 14px label: what the old breakpoints gave a 1920px
 *             display, which is the size these numbers have always been read
 *             at. Past it a panel given a quarter of the page reads as signage
 *             rather than as a dashboard.
 */
const MIN_TILE_PX = 10
const MAX_TILE_PX = 18

/** The base for an unmeasured box (jsdom, the frame before ResizeObserver
 *  fires): what the tiles used to render at on a 1080p display, the same
 *  richest-layout fallback the modes take. */
const UNMEASURED_TILE_PX = 13

/**
 * The base font size (px) for an engine panel's tiles, from the box they have
 * to live in.
 *
 * Tile typography used to key off *viewport* breakpoints, which says nothing
 * about the panel it is inside: a 2×1 cell on a 4K display got the largest
 * numbers in the set and cut them off, while a panel given a quarter of the
 * page kept its 1080p numbers and left the rest of the box empty. One base
 * here scales the whole block, because every size inside a tile is an `em`.
 *
 * `rows` is what the panel stacks vertically — the row count of its tile grid,
 * passed in because only the panel knows it. Fractional is meaningful: a
 * headline tile half again as tall as the ones under it costs 1.5.
 */
export function engineTileScale(
  { width, height }: ElementSize,
  rows: number,
  mode: EnginePanelMode,
): number {
  if (width <= 0 || height <= 0) return UNMEASURED_TILE_PX

  const forTiles = Math.max(0, height - LABEL_ROW_PX) * (mode === 'full' ? TILES_SHARE : 1)
  const byHeight = forTiles / (Math.max(rows, 1) * ROW_EM)
  const byWidth = width / WIDTH_EM

  return Math.min(Math.max(Math.min(byHeight, byWidth), MIN_TILE_PX), MAX_TILE_PX)
}

/** How the CPU-cores panel tiles its box. */
export interface CoreGridLayout {
  /** Cells per row. */
  columns: number
  /** Whether a cell has room for the core's own number and load, or is only
   *  big enough to be a block of colour in the texture. */
  labelled: boolean
}

/** The aspect ratio assumed for a box nothing has measured yet — wider than
 *  tall, which is what a grid cell is at every preset size. */
const UNMEASURED_ASPECT = 2

/** A cell narrower than this cannot hold "63" and "100%" beside each other. */
const LABEL_MIN_WIDTH_PX = 44
/** A cell shorter than this cannot hold the two lines a label needs. */
const LABEL_MIN_HEIGHT_PX = 26

/**
 * How to lay `cores` core cells out in a measured box: the column count that
 * gets the cells closest to square, and whether they came out big enough to
 * label.
 *
 * Square cells are the goal because the grid is read as a texture — a row of
 * slivers says nothing about which cores are busy. A 96-core host in a 1×1
 * cell therefore gets an unlabelled block of colour, and the same host across a
 * 6×4 panel gets a labelled one, from the same component.
 *
 * Unmeasured boxes get the richest layout, the same fallback rule as
 * `hardwarePanelMode`.
 */
export function coreGridLayout({ width, height }: ElementSize, cores: number): CoreGridLayout {
  if (cores <= 0) return { columns: 1, labelled: true }

  const measured = width > 0 && height > 0
  const aspect = measured ? width / height : UNMEASURED_ASPECT
  const columns = Math.min(cores, Math.max(1, Math.round(Math.sqrt(cores * aspect))))
  if (!measured) return { columns, labelled: true }

  const rows = Math.ceil(cores / columns)
  const labelled =
    width / columns >= LABEL_MIN_WIDTH_PX && height / rows >= LABEL_MIN_HEIGHT_PX
  return { columns, labelled }
}

/**
 * The gauge column's square size for a measured content height: fill the row
 * up to the size the pre-grid dashboard capped its gauges at. Unmeasured
 * boxes get the cap, consistent with `hardwarePanelMode`'s richest-layout
 * fallback.
 */
export function gaugeSizePx(height: number): number {
  if (height <= 0) return 96
  return Math.max(40, Math.min(96, height - 8))
}
