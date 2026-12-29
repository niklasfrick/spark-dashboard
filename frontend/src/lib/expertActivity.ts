/**
 * What the expert activity panel draws and says: where each cell of the map
 * lies, how bright it is as time passes, and what it stands for.
 *
 * The way cells are packed, the measure of a busy expert, and the times of the
 * heat, the sparks and the ripples come from Basalt's own dashboard
 * (`serve/web/app.js`). Its license is in `public/licenses/basalt-mit.txt`.
 */

import type { ExpertActivity } from '@/types/metrics'
import { formatNumber } from './format'

/** A row of hexagons starts this much of a pitch under the one above it. */
const ROW_STEP = Math.sqrt(3) / 2
/** Between two cells: 2 px, and less where cells are so small that 2 px would
 *  be most of the map. */
const GAP_PX = 2
const GAP_SHARE = 0.2

/** Hexagons with a point at the top, every other row half a cell further in. */
export interface Honeycomb {
  /** From a cell's centre to its corners. */
  radius: number
  /** The centre of each cell, in reading order. */
  centers: readonly (readonly [x: number, y: number])[]
}

/** `cells` hexagons in a box, with as many to a row as makes them largest. Null
 *  without a box to fill. */
export function honeycomb(cells: number, width: number, height: number): Honeycomb | null {
  if (cells < 1 || width <= 0 || height <= 0) return null
  let pitch = 0
  let columns = 1
  for (let c = 1; c <= cells; c++) {
    const rows = Math.ceil(cells / c)
    const fits = Math.min(
      width / (rows > 1 ? c + 0.5 : c),
      height / ((rows - 1) * ROW_STEP + 2 / Math.sqrt(3)),
    )
    if (fits > pitch) {
      pitch = fits
      columns = c
    }
  }
  const rows = Math.ceil(cells / columns)
  const radius = (pitch - Math.min(GAP_PX, pitch * GAP_SHARE)) / Math.sqrt(3)
  const left = (width - pitch * (rows > 1 ? columns + 0.5 : columns)) / 2 + pitch / 2
  const top = (height - (rows - 1) * pitch * ROW_STEP) / 2
  return {
    radius,
    centers: Array.from({ length: cells }, (_, i) => {
      const row = Math.floor(i / columns)
      return [left + ((i % columns) + (row % 2) / 2) * pitch, top + row * pitch * ROW_STEP]
    }),
  }
}

/** The value `share` of the way through `values` in order. */
function quantile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0
}

/**
 * How hot each cell gets, 0 to 1, of the lookups a second it has. Against the
 * rest of the map: in a map of sums every cell is always looked up, and only
 * the ones above the usual rate say something. The busiest 3 in 100 are as hot
 * as it gets, so that a single one does not leave the others cold.
 */
export function heatOf(routed: readonly number[]): number[] {
  const usual = quantile(routed, 0.3)
  const range = Math.max(1, quantile(routed, 0.97) - usual)
  return routed.map((rate) => Math.min(1, Math.max(0, rate - usual) / range))
}

/** How much each cell has been in use lately, 0 to 1: about 0.15 at the middle
 *  of the map, and 0.8 at ten times that. */
export function traceOf(recent: readonly number[]): number[] {
  const middle = Math.max(1, quantile(recent, 0.5))
  return recent.map((lookups) => 1 - Math.exp(-lookups / middle / 6))
}

/** In how many seconds a cell goes 63 % of the way to where it is headed. */
const HEATS_UP_S = 0.25
const COOLS_DOWN_S = 1.4
const TRACE_S = 0.6
const SPARK_S = 0.28
const RIPPLE_S = 0.9

/** The most sparks a second on the whole map. A busy model looks up thousands
 *  of experts in that time, and each cell keeps its share of them. */
const SPARKS_PER_S = 70
const SPARK_SHARE = 0.9
/** A hot cell sends a ripple out with one spark in eight. */
const RIPPLE_FROM = 0.6
const RIPPLE_CHANCE = 0.12
const RIPPLES = 10

/** Of the brightness, what a cell's trace alone is worth. */
const TRACE_SHARE = 0.25
/** Closer than this to where it is headed, a cell is there: half a step of what
 *  can be told apart. */
const NEAR = 0.01

const near = (from: number, to: number, seconds: number, time: number) => {
  const at = to + (from - to) * Math.exp(-seconds / time)
  return Math.abs(at - to) < NEAR ? to : at
}

/** An outline that widens from a cell and fades. */
export interface Ripple {
  cell: number
  /** 0 to 1. */
  age: number
}

/**
 * The map as it moves. A cell heats up fast while its expert is in use and
 * cools down slowly, over a faint trace of the last seconds. Its sparks come at
 * random, as often as its lookups were counted.
 */
export class ExpertField {
  readonly cells: number
  readonly ripples: Ripple[] = []
  private readonly heat: Float64Array
  private readonly trace: Float64Array
  private readonly spark: Float64Array
  private headed: { heat: number[]; trace: number[] }
  /** The sparks a second each cell has. */
  private sparks: number[]

  constructor(cells: number) {
    this.cells = cells
    this.heat = new Float64Array(cells)
    this.trace = new Float64Array(cells)
    this.spark = new Float64Array(cells)
    this.headed = { heat: Array(cells).fill(0), trace: Array(cells).fill(0) }
    this.sparks = Array(cells).fill(0)
  }

  /** Takes a new sample, for the cells to head to from where they are. */
  aim({ routed, recent }: Pick<ExpertActivity, 'routed' | 'recent'>): void {
    this.headed = { heat: heatOf(routed), trace: traceOf(recent) }
    const all = routed.reduce((sum, rate) => sum + rate, 0)
    const kept = all > SPARKS_PER_S ? SPARKS_PER_S / all : 1
    this.sparks = routed.map((rate) => rate * kept)
  }

  /** What the last sample says, without any motion. */
  settle(): void {
    this.heat.set(this.headed.heat)
    this.trace.set(this.headed.trace)
    this.spark.fill(0)
    this.ripples.length = 0
  }

  /** Moves on by `seconds`. False once nothing moves until the next sample. */
  advance(seconds: number, random: () => number = Math.random): boolean {
    const { heat, trace } = this.headed
    let moving = false
    for (let i = 0; i < this.cells; i++) {
      this.heat[i] = near(
        this.heat[i],
        heat[i],
        seconds,
        heat[i] > this.heat[i] ? HEATS_UP_S : COOLS_DOWN_S,
      )
      this.trace[i] = near(this.trace[i], trace[i], seconds, TRACE_S)
      this.spark[i] = near(this.spark[i], 0, seconds, SPARK_S)
      if (this.sparks[i] > 0) {
        moving = true
        if (random() < this.sparks[i] * seconds) {
          this.spark[i] = 1
          const ripples = heat[i] > RIPPLE_FROM && this.ripples.length < RIPPLES
          if (ripples && random() < RIPPLE_CHANCE) this.ripples.push({ cell: i, age: 0 })
        }
      }
      moving ||=
        this.heat[i] !== heat[i] || this.trace[i] !== trace[i] || this.spark[i] !== 0
    }
    for (const ripple of this.ripples) ripple.age += seconds / RIPPLE_S
    const live = this.ripples.filter(({ age }) => age < 1)
    this.ripples.splice(0, this.ripples.length, ...live)
    return moving || live.length > 0
  }

  /** How bright a cell is, from 0 at rest to 1. */
  brightness(cell: number): number {
    const rest = this.trace[cell] * TRACE_SHARE
    return rest + (1 - rest) * Math.max(this.heat[cell], this.spark[cell] * SPARK_SHARE)
  }
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)

/** "19,200/s", or one decimal where that is all there is to see. */
const perSecond = (rate: number) => `${formatNumber(rate, rate < 10 ? 1 : 0)}/s`

/** How many experts one cell stands for: "17 or 18 experts". */
function expertsPerCell({ total, cells, routed }: ExpertActivity): string {
  const each = cells === 'Sampled' ? 1 : total / routed.length
  if (each === 1) return '1 expert'
  const [least, most] = [Math.floor(each), Math.ceil(each)]
  return `${least === most ? least : `${formatNumber(least)} or ${formatNumber(most)}`} experts`
}

/** Whether the map leaves experts out. */
const isSample = ({ total, cells, routed }: ExpertActivity) =>
  cells === 'Sampled' && routed.length < total

/** What stands beside the map, the most telling first: what a cell of it is, and
 *  how much the experts are used. A sample's lookups are not the model's, so
 *  they do not read as such. */
export function expertFacts(activity: ExpertActivity): { name: string; value: string }[] {
  const rate = sum(activity.routed)
  const lookups = rate > 0 ? perSecond(rate) : 'None now'
  const total = formatNumber(activity.total)
  const cell = { name: 'Each cell', value: expertsPerCell(activity) }
  if (!isSample(activity)) {
    return [cell, { name: 'Lookups', value: lookups }, { name: 'Experts', value: total }]
  }
  const shown = `${formatNumber(activity.routed.length)} of ${total}`
  return [{ name: 'Experts shown', value: shown }, { name: 'Their lookups', value: lookups }, cell]
}

/** The map in words, for whoever does not see it. The busiest cell speaks for
 *  the others, which are too many to read out. */
export function expertSentence(activity: ExpertActivity): string {
  const { routed, total } = activity
  const shown = isSample(activity)
    ? `${formatNumber(routed.length)} of ${formatNumber(total)} experts`
    : `${formatNumber(total)} experts`
  const busy = routed.filter((rate) => rate > 0).length
  const now =
    busy === 0
      ? 'No lookups now.'
      : `${formatNumber(busy)} of ${formatNumber(routed.length)} cells in use, ` +
        `${perSecond(sum(routed))} lookups, at most ${perSecond(Math.max(...routed))} in one cell.`
  return `Expert activity now. ${shown}, ${expertsPerCell(activity)} to a cell. ${now}`
}
