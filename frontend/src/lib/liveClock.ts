/** The sample interval assumed until two samples have arrived: the backend's
 *  default poll interval. */
const DEFAULT_INTERVAL_MS = 500
/** How many recent gaps between samples the interval is the median of. */
const GAPS_KEPT = 9
/** Room on top of one interval for a late sample, until deliveries have been
 *  seen to need less. */
const INITIAL_MARGIN_MS = 250
/** On top of the latest recent delivery: a frame to draw the sample in and one
 *  to paint it. */
const SAFETY_MS = 35
/** The most room kept for a late sample. */
const MAX_MARGIN_MS = 500
/** A sample this much later than its interval is a stall (a busy or hidden
 *  page, a skipped poll), not delivery jitter, and is not planned for. Never
 *  more than half an interval: a sample that late lands nearer the next one's
 *  time than its own. */
const STALL_MS = 500
/** How long back the margin covers deliveries: a minute. */
const DELIVERIES_KEPT_MS = 60_000
/** How long the margin watches deliveries before it trusts them over its
 *  first guess: long enough to have seen a hiccup that comes every 10 to 20 s.
 *  The axis spans the fewest seconds, so a late sample shows most, right after
 *  the page opens. */
const DELIVERIES_TRUSTED_MS = 20_000
/** How fast the margin may change, in ms per ms of page time. The axis then
 *  never runs more than this share faster or slower than real time. */
const SLEW = 0.1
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
 * lands, so the line always reaches the edge and scrolls at a steady speed.
 * The margin is as small as the last minute of deliveries allows: the latest of
 * them, plus two frames. Until it has watched them for 20 s it keeps a first
 * guess.
 *
 * The axis end never jumps. Whatever a sample changes (a faster delivery, a
 * new interval, a late one that needs more room) is taken up by the margin,
 * which then eases to where it should be at a tenth of real time. Only a clock
 * that jumped moves the axis at once.
 */
export class LiveClock {
  /** Page time minus sample time, for the fastest recent delivery. */
  private offset: number | null = null
  private observedAt = 0
  private newest = -Infinity
  private gaps: number[] = []
  private intervalMs = DEFAULT_INTERVAL_MS
  /** How late each recent sample landed past its interval, and when. */
  private lateness: Array<{ at: number; late: number }> = []
  /** When the first delivery the margin counts landed. */
  private watchedSince: number | null = null
  /** The margin: `margin` at page time `marginSince`, heading for
   *  `marginTarget`. */
  private margin = INITIAL_MARGIN_MS
  private marginSince = 0
  private marginTarget = INITIAL_MARGIN_MS

  /** A sample stamped `timestamp` arrived at page time `receivedAt`. */
  observe(timestamp: number, receivedAt: number): void {
    const before = this.axisEnd(receivedAt)
    const observed = receivedAt - timestamp
    const estimate = this.offsetAt(receivedAt)
    const resync = estimate === null || observed - estimate > RESYNC_MS
    if (!resync && timestamp > this.newest) {
      // How far past the previous sample the axis could have run before this
      // one landed, beyond the usual interval: once there is a usual interval
      // to go by, not the one assumed before any gap was seen.
      const late = observed - estimate + (timestamp - this.newest) - this.intervalMs
      if (this.gaps.length > 0 && late < Math.min(STALL_MS, this.intervalMs / 2)) {
        this.lateness.push({ at: receivedAt, late })
        this.watchedSince ??= receivedAt
      }
      while (this.lateness.length && this.lateness[0].at < receivedAt - DELIVERIES_KEPT_MS) {
        this.lateness.shift()
      }
      this.learnGaps([timestamp - this.newest])
    }
    this.offset = resync ? observed : Math.min(estimate, observed)
    this.newest = resync ? timestamp : Math.max(this.newest, timestamp)
    this.observedAt = receivedAt

    this.marginTarget =
      this.watchedSince === null || receivedAt - this.watchedSince < DELIVERIES_TRUSTED_MS
        ? INITIAL_MARGIN_MS
        : Math.min(MAX_MARGIN_MS, Math.max(0, ...this.lateness.map((l) => l.late)) + SAFETY_MS)
    // Carry on from where the axis was, unless that is too far off to ease from.
    const carried = before === null ? null : receivedAt - this.offset - this.intervalMs - before
    this.margin =
      carried === null || resync || Math.abs(carried - this.marginTarget) > MAX_MARGIN_MS
        ? this.marginTarget
        : carried
    this.marginSince = receivedAt
  }

  /**
   * Samples stamped `timestamps`, oldest first, that the backend kept from
   * before the page connected. They landed all at once, so they say how often
   * samples come but not how late they land. Taken before the first sample
   * arrives live, so the axis starts at the right interval behind it.
   */
  backfill(timestamps: number[]): void {
    if (this.offset !== null) return
    this.learnGaps(timestamps.slice(1).map((t, i) => t - timestamps[i]))
  }

  private learnGaps(gaps: number[]): void {
    this.gaps.push(...gaps)
    this.gaps.splice(0, this.gaps.length - GAPS_KEPT)
    if (this.gaps.length === 0) return
    const sorted = [...this.gaps].sort((a, b) => a - b)
    // Rounded, so a millisecond of jitter in the median does not nudge the axis.
    this.intervalMs = Math.round(sorted[Math.floor(sorted.length / 2)] / 10) * 10
  }

  /** The end of the time axis at page time `now`. Null before the first sample. */
  axisEnd(now: number): number | null {
    const offset = this.offsetAt(now)
    return offset === null ? null : now - offset - this.intervalMs - this.marginAt(now)
  }

  /** How long after a sample lands the next one is due at the latest. */
  dueIn(): number {
    return this.intervalMs + this.marginTarget
  }

  /** One that stands where this one does now, and learns nothing more. */
  copy(): LiveClock {
    return Object.assign(new LiveClock(), this, {
      gaps: [...this.gaps],
      lateness: [...this.lateness],
    })
  }

  /** The axis end when the newest sample arrived: what a chart renders with,
   *  and scrolls on from until the next one. */
  settledAxisEnd(): number | null {
    return this.axisEnd(this.observedAt)
  }

  private marginAt(now: number): number {
    const step = Math.max(0, now - this.marginSince) * SLEW
    return this.marginTarget > this.margin
      ? Math.min(this.marginTarget, this.margin + step)
      : Math.max(this.marginTarget, this.margin - step)
  }

  private offsetAt(now: number): number | null {
    return this.offset === null ? null : this.offset + (now - this.observedAt) * DRIFT
  }
}
