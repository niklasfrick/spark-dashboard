/** Where the words on a plot go, so none lies on a line or on another. */

import { valueAt, type Track } from './track'

/** The face of all text, as a canvas and `document.fonts` name it. The same as
 *  `--font-sans` in index.css. */
export const FONT_FAMILY = "'Nunito Sans', sans-serif"

let context: CanvasRenderingContext2D | null | undefined

/** What a label measures. It is hinted, so a width does not scale with its size.
 *  Without a canvas, a fair guess. */
export function textWidth(text: string, bold = false, px = 12): number {
  if (context === undefined) {
    context = document.createElement('canvas').getContext('2d')
    // As index.css sets it for the page.
    if (context) context.fontKerning = 'none'
  }
  if (!context) return text.length * (bold ? 0.63 : 0.6) * px
  context.font = `${bold ? 700 : 400} ${px}px ${FONT_FAMILY}`
  return context.measureText(text).width
}

const NAME_GAP_PX = 14
const NAME_TOP_PX = 6
const NAME_BOTTOM_PX = 4

/** Lines that end closer than this are level. */
const LEVEL_PX = 4

/** The lines by where they end, the highest first. Those that are level stay as
 *  they were `before`, or the names of two that are idle would change places
 *  with every sample. */
export function fromTheTop(ends: readonly number[], before: readonly number[]): number[] {
  const order = [...before]
  for (let last = order.length - 1; last > 0; last--) {
    for (let i = 0; i < last; i++) {
      if (ends[order[i]] - ends[order[i + 1]] > LEVEL_PX) {
        order.splice(i, 2, order[i + 1], order[i])
      }
    }
  }
  return order
}

/** Where the name of each line goes, given where the lines end: beside its own
 *  end, or as near to it as the other names leave room. In `order` from the
 *  top. */
export function placeNames(
  ends: readonly number[],
  height: number,
  order: readonly number[],
): number[] {
  const placed = [...ends]
  let floor = NAME_TOP_PX
  for (const i of order) {
    placed[i] = Math.max(floor, ends[i])
    floor = placed[i] + NAME_GAP_PX
  }
  let ceiling = height - NAME_BOTTOM_PX
  for (const i of [...order].reverse()) {
    placed[i] = Math.min(ceiling, placed[i])
    ceiling = placed[i] - NAME_GAP_PX
  }
  return placed
}

/** How far below the end of each line its name stands, whichever point of the
 *  lines they end at. */
export function namesBeside(lines: readonly Track[], height: number): Track[] {
  const asides = lines.map((): { t: number; value: number }[] => [])
  let order = lines.map((_, i) => i)
  for (const { t } of lines[0] ?? []) {
    const ends = lines.map((line) => valueAt(line, t))
    order = fromTheTop(ends, order)
    placeNames(ends, height, order).forEach((at, i) => asides[i].push({ t, value: at - ends[i] }))
  }
  return asides
}

export interface Point {
  x: number
  y: number
}

export const NOTE_HEIGHT = 18
/** The room a note keeps from the line beside it. */
const NOTE_MARGIN_PX = 3
/** A note's top relative to the ring: above it, below it, or beside its middle. */
const ABOVE = -26
const BESIDE = -9

/**
 * The top left corner of the peak's note: the first place around its ring that
 * is inside the plot and free of the line. Null when there is none.
 *
 * `line` is the line's lowest and highest reading at each point, in plot pixels
 * from left to right. `solid` says the ground below the line is filled, which
 * leaves only the places above it.
 */
export function placeNote(
  ring: Point,
  width: number,
  plot: { left: number; right: number; height: number },
  line: readonly { x: number; top: number; bottom: number }[],
  solid: boolean,
): Point | null {
  const half = width / 2
  const places: [dx: number, dy: number][] = [
    ...(solid ? [ABOVE] : [ABOVE, 12, 24, 40]).flatMap((dy): [number, number][] => [
      [0, dy],
      [12 - half, dy],
      [half - 12, dy],
    ]),
    ...[10, 24, 40].flatMap((gap): [number, number][] => [
      [-half - gap, BESIDE],
      [half + gap, BESIDE],
    ]),
  ]
  const corner = places.map(([dx, dy]) => {
    const { x, y } = { x: ring.x + dx - half, y: ring.y + dy }
    // A ring at the plot's top edge still has room beside it, a little lower,
    // and one near a side has room above or below it, a little further in.
    return dy === BESIDE
      ? { x, y: Math.max(1, y) }
      : { x: Math.max(plot.left + 2, Math.min(plot.right - 2 - width, x)), y }
  })
  return (
    corner.find(
      ({ x, y }) =>
        x >= plot.left + 2 &&
        x + width <= plot.right - 2 &&
        y >= 0 &&
        y + NOTE_HEIGHT <= plot.height &&
        isClear(line, x - NOTE_MARGIN_PX, x + width + NOTE_MARGIN_PX, y - 2, y + NOTE_HEIGHT + 2),
    ) ?? null
  )
}

/** Whether no segment of the line passes through the box. */
function isClear(
  line: readonly { x: number; top: number; bottom: number }[],
  left: number,
  right: number,
  top: number,
  bottom: number,
): boolean {
  return line.every((to, i) => {
    const from = line[i - 1] ?? to
    if (to.x < left || from.x > right) return true
    return Math.max(from.bottom, to.bottom) < top || Math.min(from.top, to.top) > bottom
  })
}
