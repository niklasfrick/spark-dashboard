/** Finding one's way in a series, whose readings are oldest first: to a time,
 *  and to a gap, where a line breaks and a run outside a limit ends. */

import type { DataPoint } from './metricsHistoryStore'

/** The place of the first reading at a time or after it. */
export function firstFrom(data: readonly DataPoint[], time: number): number {
  let lo = 0
  let hi = data.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (data[mid].timestamp < time) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** The time between two readings of a series, by its median. Zero when it has
 *  fewer than two. */
export function sampleInterval(data: readonly DataPoint[]): number {
  if (data.length < 2) return 0
  const between = new Float64Array(data.length - 1)
  for (let i = 1; i < data.length; i++) between[i - 1] = data[i].timestamp - data[i - 1].timestamp
  // The lower of two in the middle: the higher may be the gap itself.
  return between.sort()[(between.length - 1) >> 1]
}

/** Readings further apart than this many intervals have a gap between them. A
 *  poll or two that came late is not one. */
const GAP_INTERVALS = 4

/** The furthest apart two readings of a series can be with no gap between. */
export function longestStep(data: readonly DataPoint[]): number {
  return sampleInterval(data) * GAP_INTERVALS
}
