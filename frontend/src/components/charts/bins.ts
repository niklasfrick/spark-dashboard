/** Slices of time that start on the clock, for columns and heatmap cells: once
 *  one has closed it never changes. */

import type { DataPoint } from '@/lib/metricsHistoryStore'
import { firstFrom } from '@/lib/samples'

const COLUMN_SECONDS = [2, 5, 10, 15, 20, 30, 60]
/** Whole divisions of a minute, so cells line up with the clock's marks. */
const CELL_SECONDS = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60]

export interface Bin {
  start: number
  mean: number
}

export const columnLength = (least: number) => binLength(COLUMN_SECONDS, least)
export const cellLength = (least: number) => binLength(CELL_SECONDS, least)

/** The shortest slice of at least `least` ms, or the longest there is. */
function binLength(ladder: readonly number[], least: number): number {
  return (ladder.find((seconds) => seconds * 1000 >= least) ?? ladder[ladder.length - 1]) * 1000
}

/** The mean of a series in each slice that has a reading. */
export function binned(data: readonly DataPoint[], length: number): Bin[] {
  const bins: Bin[] = []
  let sum = 0
  let count = 0
  data.forEach(({ timestamp, value }, i) => {
    sum += value
    count++
    const start = Math.floor(timestamp / length) * length
    const next = data[i + 1]
    if (next && next.timestamp < start + length) return
    bins.push({ start, mean: sum / count })
    sum = 0
    count = 0
  })
  return bins
}

/** The mean of a series in one slice. Null where it has no reading there. */
export function meanWithin(
  data: readonly DataPoint[],
  start: number,
  length: number,
): number | null {
  const from = firstFrom(data, start)
  const to = firstFrom(data, start + length)
  if (from === to) return null
  let sum = 0
  for (let i = from; i < to; i++) sum += data[i].value
  return sum / (to - from)
}

/** Which of the steps cut at `bands` a value falls in, from 1. */
export function bandOf(value: number, bands: readonly number[]): number {
  return 1 + bands.filter((cut) => value >= cut).length
}
