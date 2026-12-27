/**
 * What a line says about its readings, before anything is drawn: the rounding
 * undone, one point per slice of time, and the stretches beyond a limit.
 *
 * Everything here is in time and in the series' own unit. A slice starts at a
 * fixed time, so a point is the same from one sample to the next.
 */

import type { Unit } from '@/lib/dashboard/descriptions'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import { longestStep, sampleInterval } from '@/lib/samples'

/** One point of a drawn line, and the lowest and highest reading it stands for. */
export interface Vertex {
  t: number
  value: number
  lo: number
  hi: number
}

/** A stretch of a line with no gap in it. */
export type Run = Vertex[]

/** Units a sensor rounds to a whole number. Not `count`: three requests and
 *  then four is a step the engine really made. */
const ROUNDED_UNITS: ReadonlySet<Unit> = new Set(['percent', 'celsius', 'watts', 'mhz'])

/** The step a series' source rounds to. Zero when it does not round. */
export function roundingStep(unit: Unit, data: readonly DataPoint[]): number {
  return ROUNDED_UNITS.has(unit) && data.every(({ value }) => Number.isInteger(value)) ? 1 : 0
}

/** The stretches of a series with no gap in them. */
export function splitAtGaps(data: readonly DataPoint[]): DataPoint[][] {
  const longest = longestStep(data)
  const stretches: DataPoint[][] = []
  let start = 0
  for (let i = 1; i <= data.length; i++) {
    if (i < data.length && data[i].timestamp - data[i - 1].timestamp <= longest) continue
    stretches.push(data.slice(start, i))
    start = i
  }
  return data.length === 0 ? [] : stretches
}

/**
 * The values behind readings that were rounded to `step`. Where two runs of
 * equal readings differ by one step, the value crosses halfway between them;
 * a larger change is a real jump and stays one. No value leaves its reading by
 * more than half a step.
 */
export function undoRounding(readings: readonly number[], step: number): number[] {
  const values = [...readings]
  if (step === 0) return values

  let start = 0
  for (let i = 1; i <= readings.length; i++) {
    if (i < readings.length && readings[i] === readings[start]) continue
    const value = readings[start]
    const middle = (start + i - 1) / 2
    const reach = middle - start + 0.5
    const before = readings[start - 1]
    const after = readings[i]
    for (let j = start; j < i; j++) {
      const neighbour = (j < middle ? before : after) ?? value
      if (Math.abs(neighbour - value) > step) continue
      values[j] += ((neighbour - value) / 2) * (Math.abs(j - middle) / reach)
    }
    start = i
  }
  return values
}

/** The finest slice a line is drawn in. */
const SLICE_PX = 2
/** Slices are whole multiples of the backend's own interval, so while the axis
 *  still widens they change length a few times and not with every sample. */
const SLICE_UNIT_MS = 500

/** How much time one point of a line stands for. */
export function sliceLength(pxPerMs: number): number {
  return Math.max(1, Math.ceil(SLICE_PX / pxPerMs / SLICE_UNIT_MS)) * SLICE_UNIT_MS
}

/**
 * How far behind the newest reading a line of these is final. Its last slices
 * are redrawn with what they still get, so an axis that ends this much earlier
 * shows no line that changes: 5 px at most. With one reading a slice there is
 * nothing to wait for.
 */
export function settlingTime(pxPerMs: number, data: readonly DataPoint[]): number {
  const interval = sampleInterval(data) || SLICE_UNIT_MS
  // Rounded, or a millisecond more or less between readings would move the axis.
  const readings = Math.round((sliceLength(pxPerMs) / interval) * 10) / 10
  if (!(readings > 1)) return 0
  // From the mean of the last slice that is over to the newest reading, at most.
  return interval * (Math.ceil(readings - 0.5) / 2 + Math.ceil(readings) - 0.5)
}

/**
 * One point per slice of time: the mean of its readings, at the mean of their
 * times. The last slice of a run is still filling, so it is drawn at its newest
 * reading and the line ends where the data does.
 */
function slice(stretch: readonly DataPoint[], values: readonly number[], length: number): Run {
  const run: Run = []
  let from = 0
  for (let i = 1; i <= stretch.length; i++) {
    const open = i === stretch.length
    if (!open && sliceOf(stretch[i], length) === sliceOf(stretch[from], length)) continue
    let t = 0
    let value = 0
    let lo = Infinity
    let hi = -Infinity
    for (let j = from; j < i; j++) {
      t += stretch[j].timestamp - stretch[from].timestamp
      value += values[j]
      lo = Math.min(lo, stretch[j].value)
      hi = Math.max(hi, stretch[j].value)
    }
    run.push(
      open
        ? { t: stretch[i - 1].timestamp, value: values[i - 1], lo, hi }
        : { t: stretch[from].timestamp + t / (i - from), value: value / (i - from), lo, hi },
    )
    from = i
  }
  return run
}

const sliceOf = (point: DataPoint, length: number) => Math.floor(point.timestamp / length)

/** The line of a series, one run per stretch of it without a gap. */
export function honestLine(data: readonly DataPoint[], step: number, length: number): Run[] {
  return splitAtGaps(data).map((stretch) =>
    slice(stretch, undoRounding(stretch.map(({ value }) => value), step), length),
  )
}

/** The highest reading from a time on, the newest of several as high. */
export function highest(data: readonly DataPoint[], from: number): DataPoint | undefined {
  let peak: DataPoint | undefined
  for (let i = data.length - 1; i >= 0 && data[i].timestamp >= from; i--) {
    if (!peak || data[i].value > peak.value) peak = data[i]
  }
  return peak
}

/**
 * Parts of a whole piled up: for each part, its own value on top of every part
 * below it. Only times every part has a reading for, since a sum with one
 * missing would draw a drop the whole never made.
 */
export function pileUp(parts: readonly (readonly DataPoint[])[]): DataPoint[][] {
  const piled: DataPoint[][] = parts.map(() => [])
  const at = parts.map(() => 0)
  for (const { timestamp } of parts[0] ?? []) {
    const values = parts.map((part, n) => {
      while (part[at[n]]?.timestamp < timestamp) at[n]++
      return part[at[n]]?.timestamp === timestamp ? part[at[n]].value : null
    })
    if (values.includes(null)) continue
    let sum = 0
    values.forEach((value, n) => {
      sum += value ?? 0
      piled[n].push({ timestamp, value: sum })
    })
  }
  return piled
}

export interface EdgePoint {
  t: number
  value: number
}

/**
 * The stretches of a line above a limit, by its raw readings: each starts and
 * ends where the edge crosses the limit, or where the data does.
 */
export function beyond(run: Run, limit: number): EdgePoint[][] {
  const stretches: EdgePoint[][] = []
  let open: EdgePoint[] | null = null
  let previous: EdgePoint | null = null
  for (const vertex of run) {
    const point = { t: vertex.t, value: vertex.hi }
    const out = point.value > limit
    if (previous && out !== (open !== null)) {
      const crossing = at(previous, point, (limit - previous.value) / (point.value - previous.value))
      if (open) open.push(crossing)
      else stretches.push((open = [crossing]))
    } else if (out && !open) {
      stretches.push((open = []))
    }
    if (out) open?.push(point)
    else open = null
    previous = point
  }
  return stretches
}

/** The stretches cut at a time: what lies before it, and what lies after. A
 *  time of null leaves everything before. */
export function cutAt(
  stretches: readonly EdgePoint[][],
  time: number | null,
): { before: EdgePoint[][]; after: EdgePoint[][] } {
  if (time === null) return { before: [...stretches], after: [] }
  const before: EdgePoint[][] = []
  const after: EdgePoint[][] = []
  for (const stretch of stretches) {
    const from = stretch.findIndex(({ t }) => t >= time)
    if (from === -1) before.push(stretch)
    else if (from === 0) after.push(stretch)
    else {
      const [last, next] = [stretch[from - 1], stretch[from]]
      const cut = at(last, next, (time - last.t) / (next.t - last.t))
      before.push([...stretch.slice(0, from), cut])
      after.push([cut, ...stretch.slice(from)])
    }
  }
  return { before, after }
}

function at(from: EdgePoint, to: EdgePoint, share: number): EdgePoint {
  return { t: from.t + (to.t - from.t) * share, value: from.value + (to.value - from.value) * share }
}
