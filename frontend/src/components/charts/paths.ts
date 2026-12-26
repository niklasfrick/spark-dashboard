/**
 * SVG path data for marks drawn on time: seconds since an origin across, plot
 * pixels down. A mark is drawn once per sample and a transform carries it
 * along, so nothing here knows where the axis has got to.
 */

import { beyond, type EdgePoint, type Run, type Vertex } from './line'
import type { Bin } from './bins'
import type { YOf } from './scale'

export interface Across {
  /** The time the marks' zero stands for. */
  origin: number
  /** How far apart the plot holds two times now. Only gaps of a fixed width
   *  between marks depend on it. */
  pxPerMs: number
}

const HOUR_MS = 3_600_000

/** The origin holds still for an hour, so marks whose readings did not change
 *  stay as they were drawn. */
export function acrossOf([start, end]: [number, number], width: number): Across {
  return { origin: Math.floor(start / HOUR_MS) * HOUR_MS, pxPerMs: width / (end - start) }
}

const px = (value: number) => value.toFixed(2)
const seconds = (t: number, { origin }: Across) => ((t - origin) / 1000).toFixed(3)

/** The line itself: straight segments, and a gap where the data has one. A
 *  reading on its own is a dot, which a round cap makes of no length at all. */
export function linePath(runs: readonly Run[], across: Across, y: YOf): string {
  return runs
    .map(
      (run) =>
        'M' +
        run.map(({ t, value }) => `${seconds(t, across)} ${px(y(value))}`).join('L') +
        (run.length === 1 ? 'h0' : ''),
    )
    .join('')
}

/** What lies between two heights of each run, such as its lowest and highest
 *  readings. */
export function betweenPath(
  runs: readonly Run[],
  across: Across,
  top: (vertex: Vertex) => number,
  bottom: (vertex: Vertex) => number,
): string {
  return runs
    .map((run) => {
      const there = run.map((v) => `${seconds(v.t, across)} ${px(top(v))}`)
      const back = run.map((v) => `${seconds(v.t, across)} ${px(bottom(v))}`).reverse()
      return `M${[...there, ...back].join('L')}Z`
    })
    .join('')
}

/** What lies between a limit and the stretches of a line beyond it. */
export function excessPath(
  stretches: readonly EdgePoint[][],
  across: Across,
  y: YOf,
  limit: number,
): string {
  return stretches
    .map((stretch) => {
      const [first, last] = [stretch[0], stretch[stretch.length - 1]]
      const edge = stretch.map(({ t, value }) => `${seconds(t, across)} ${px(y(value))}`)
      const base = px(y(limit))
      return `M${[`${seconds(first.t, across)} ${base}`, ...edge, `${seconds(last.t, across)} ${base}`].join('L')}Z`
    })
    .join('')
}

/** Every stretch of a line beyond a limit. */
export const beyondAll = (runs: readonly Run[], limit: number, below?: boolean): EdgePoint[][] =>
  runs.flatMap((run) => beyond(run, limit, below))

/** One box per bin, `gapPx` narrower than its slice of time. */
export function boxesPath(
  bins: readonly Bin[],
  length: number,
  gapPx: number,
  across: Across,
  top: (bin: Bin) => number,
  bottom: (bin: Bin) => number,
): string {
  const inset = gapPx / 2 / across.pxPerMs
  return bins
    .map((bin) => {
      const [left, right] = [bin.start + inset, bin.start + length - inset]
      return `M${seconds(left, across)} ${px(top(bin))}H${seconds(right, across)}V${px(bottom(bin))}H${seconds(left, across)}Z`
    })
    .join('')
}
