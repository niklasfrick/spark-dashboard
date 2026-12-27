/** What a mark follows: values at times, oldest first, and evenly from each to
 *  the next. A line is one, at its points. */
export type Track = readonly { t: number; value: number }[]

/** The value at a time. Beyond an end, the one at that end. */
export function valueAt(track: Track, t: number): number {
  let i = track.length - 1
  while (i > 0 && track[i - 1].t >= t) i--
  const [from, to] = [track[i - 1], track[i]]
  if (!from || to.t <= t) return to?.value ?? 0
  return from.value + ((to.value - from.value) * (t - from.t)) / (to.t - from.t)
}
