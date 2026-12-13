/** The sample interval assumed until two samples have arrived. */
const DEFAULT_INTERVAL_MS = 1000
/** How many recent gaps between samples the interval is the median of. */
const GAPS_KEPT = 9
/** Room on top of one interval for a sample that arrives late. */
const MARGIN_MS = 250
/** How fast the delivery estimate creeps later, in ms per ms of page time, so
 *  it follows the two clocks drifting apart. */
const DRIFT = 0.001
/** A delivery this much later than the estimate means a clock jumped: start
 *  over from it rather than creep there. */
const RESYNC_MS = 5000

/**
 * Where "now" is on the charts' time axis.
 *
 * Samples carry the backend's timestamps and the page animates on its own
 * monotonic clock. Each snapshot reaches the page a little late, by a different
 * amount each time. The clock maps page time onto sample time through the
 * fastest delivery seen recently, which a late snapshot cannot move, and lets
 * that estimate creep later slowly to follow drift between the two clocks.
 *
 * The axis ends one sample interval plus a margin behind that "now". The newest
 * segment is then still sliding in at the right edge when the next sample
 * lands, so the line always reaches the edge and scrolls at a constant speed.
 */
export class LiveClock {
  /** Page time minus sample time, for the fastest recent delivery. */
  private offset: number | null = null
  private observedAt = 0
  private newest = -Infinity
  private gaps: number[] = []
  private intervalMs = DEFAULT_INTERVAL_MS

  /** A sample stamped `timestamp` arrived at page time `receivedAt`. */
  observe(timestamp: number, receivedAt: number): void {
    const observed = receivedAt - timestamp
    const estimate = this.offsetAt(receivedAt)
    const resync = estimate === null || observed - estimate > RESYNC_MS
    if (!resync && timestamp > this.newest) {
      this.gaps.push(timestamp - this.newest)
      if (this.gaps.length > GAPS_KEPT) this.gaps.shift()
      const sorted = [...this.gaps].sort((a, b) => a - b)
      // Rounded, so a millisecond of jitter in the median does not nudge the axis.
      this.intervalMs = Math.round(sorted[Math.floor(sorted.length / 2)] / 10) * 10
    }
    this.offset = resync ? observed : Math.min(estimate, observed)
    this.newest = resync ? timestamp : Math.max(this.newest, timestamp)
    this.observedAt = receivedAt
  }

  /** The end of the time axis at page time `now`. Null before the first sample. */
  axisEnd(now: number): number | null {
    const offset = this.offsetAt(now)
    return offset === null ? null : now - offset - this.intervalMs - MARGIN_MS
  }

  /** The axis end when the newest sample arrived: what a chart renders with,
   *  and scrolls on from until the next one. */
  settledAxisEnd(): number | null {
    return this.axisEnd(this.observedAt)
  }

  private offsetAt(now: number): number | null {
    return this.offset === null ? null : this.offset + (now - this.observedAt) * DRIFT
  }
}
