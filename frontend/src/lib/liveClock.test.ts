import { describe, expect, it } from 'vitest'
import { LiveClock } from './liveClock'

const T0 = 1_700_000_000_000

/** A sample a second, sample `i` landing `late(i)` ms after it is due. */
function feed(clock: LiveClock, from: number, to: number, late: (i: number) => number = () => 0) {
  for (let i = from; i < to; i++) clock.observe(T0 + i * 1000, i * 1000 + late(i))
}

/** How far the axis end trails "now" in sample time, for samples due on the second. */
const lagAt = (clock: LiveClock, now: number) => T0 + now - clock.axisEnd(now)!

describe('LiveClock', () => {
  it('has no axis before the first sample', () => {
    expect(new LiveClock().axisEnd(0)).toBeNull()
  })

  it('ends barely more than one interval behind when samples land on time', () => {
    const clock = new LiveClock()
    // Up to 20 ms late, and now and then right on time.
    feed(clock, 0, 70, (i) => (i * 7) % 21)
    const lag = lagAt(clock, 69_500)
    // Room for the latest of them, and not much more.
    expect(lag).toBeGreaterThan(1000 + 20)
    expect(lag).toBeLessThan(1000 + 60)
  })

  it('keeps room for a late sample until it has watched deliveries for 20 s', () => {
    const clock = new LiveClock()
    feed(clock, 0, 22)
    // On time for 19 s: too short to rule out a hiccup that comes now and then.
    expect(lagAt(clock, 21_500)).toBeGreaterThan(1000 + 240)
    // At 20 s it trusts them, and the margin eases down over the seconds after.
    feed(clock, 22, 27)
    expect(lagAt(clock, 26_500)).toBeLessThan(1000 + 60)
  })

  it('makes room for a late sample by easing, never jumping', () => {
    const clock = new LiveClock()
    feed(clock, 0, 70)
    const before = lagAt(clock, 69_500)

    // Due at 70 000, landed 300 ms late. The axis slows, at most by a tenth,
    // until the next sample that late would still land in time.
    clock.observe(T0 + 70_000, 70_300)
    let previous = clock.axisEnd(70_300)!
    for (let now = 70_316; now < 74_000; now += 16) {
      if (now % 1000 < 16) clock.observe(T0 + Math.floor(now / 1000) * 1000, now)
      const end = clock.axisEnd(now)!
      expect(end - previous).toBeGreaterThan(16 * 0.9 - 0.1)
      expect(end - previous).toBeLessThan(16 * 1.1 + 0.1)
      previous = end
    }
    expect(lagAt(clock, 73_990)).toBeGreaterThan(before + 299)
    expect(lagAt(clock, 73_990)).toBeLessThan(1000 + 300 + 60)
  })

  it('never jumps when a sample lands, however late or early', () => {
    const clock = new LiveClock()
    feed(clock, 0, 5)
    // 0–90 ms late, the delivery estimate creeping later between the prompt
    // ones and pulled back by them; now and then a sample 300 ms late.
    const late = (i: number) => (i % 37 === 0 ? 300 : (i * 53) % 91)
    let now = 4000
    let previous = clock.axisEnd(now)!
    for (let i = 5; i < 120; i++) {
      const due = i * 1000 + late(i)
      for (; now + 16 <= due; now += 16) {
        const end = clock.axisEnd(now + 16)!
        expect(end - previous).toBeGreaterThan(16 * 0.9 - 0.1)
        expect(end - previous).toBeLessThan(16 * 1.1 + 0.1)
        previous = end
      }
      const end = clock.axisEnd(due)!
      clock.observe(T0 + i * 1000, due)
      expect(clock.axisEnd(due)).toBeCloseTo(end, 6)
    }
  })

  it('does not plan for a stall', () => {
    const clock = new LiveClock()
    feed(clock, 0, 70)
    const before = lagAt(clock, 69_500)
    // A hidden tab, or a skipped poll: two seconds late.
    clock.observe(T0 + 70_000, 72_000)
    feed(clock, 73, 80)
    expect(Math.abs(lagAt(clock, 79_500) - before)).toBeLessThan(10)
  })

  it('takes the room back once late samples are a minute behind it', () => {
    const clock = new LiveClock()
    feed(clock, 0, 70, (i) => (i === 10 ? 300 : 0))
    expect(lagAt(clock, 69_500)).toBeGreaterThan(1000 + 300)
    // Sixty samples on from it, and eased back over the three seconds after.
    feed(clock, 70, 76)
    expect(lagAt(clock, 75_500)).toBeLessThan(1000 + 60)
  })

  it('ends one interval plus a margin behind the newest sample', () => {
    const clock = new LiveClock()
    for (let i = 0; i < 5; i++) clock.observe(T0 + i * 2000, i * 2000)
    const lag = T0 + 8000 - clock.axisEnd(8000)!
    expect(lag).toBeGreaterThan(2000)
    expect(lag).toBeLessThan(2500)
  })

  it('says when the next sample is due: as the axis gets to this one', () => {
    const clock = new LiveClock()
    feed(clock, 0, 70, (i) => (i * 7) % 21)
    const landed = 69_000 + ((69 * 7) % 21)
    expect(clock.dueIn()).toBeGreaterThan(1000 + 20)
    expect(clock.dueIn()).toBeLessThan(1000 + 60)
    expect(Math.abs(clock.axisEnd(landed + clock.dueIn())! - (T0 + 69_000))).toBeLessThan(30)
  })

  it('starts over when the backend clock jumps back', () => {
    const clock = new LiveClock()
    for (let i = 0; i < 5; i++) clock.observe(T0 + i * 1000, i * 1000)
    // The next sample is stamped a minute earlier than the sequence says.
    clock.observe(T0 + 5000 - 60_000, 5000)
    expect(T0 + 5000 - 60_000 - clock.axisEnd(5000)!).toBeLessThan(2000)
  })

  describe('at two samples a second', () => {
    /** A sample every 500 ms, sample `i` landing `late(i)` ms after it is due. */
    function feedHalf(clock: LiveClock, from: number, to: number, late: (i: number) => number = () => 0) {
      for (let i = from; i < to; i++) clock.observe(T0 + i * 500, i * 500 + late(i))
    }

    it('ends barely more than half a second behind when samples land on time', () => {
      const clock = new LiveClock()
      feedHalf(clock, 0, 140, (i) => (i * 7) % 21)
      const lag = lagAt(clock, 69_750)
      expect(lag).toBeGreaterThan(500 + 20)
      expect(lag).toBeLessThan(500 + 60)
    })

    it('waits 20 s, not twenty deliveries, before it trusts them', () => {
      const clock = new LiveClock()
      // Forty deliveries in 19.5 s.
      feedHalf(clock, 0, 41)
      expect(lagAt(clock, 20_250)).toBeGreaterThan(500 + 240)
    })

    it('starts at the interval a backfill shows, before the first live sample', () => {
      const clock = new LiveClock()
      clock.backfill([T0 - 2_000, T0 - 1_500, T0 - 1_000, T0 - 500])
      clock.observe(T0, 0)
      expect(T0 - clock.axisEnd(0)!).toBeCloseTo(500 + 250, 0)
    })

    it('does not plan for a sample more than half an interval late', () => {
      const clock = new LiveClock()
      // 400 ms polls; now and then a sample lands with the next one, as if
      // its poll was skipped. That must not hold 400 ms of margin for a minute.
      for (let i = 0; i < 100; i++) clock.observe(T0 + i * 400, i * 400 + (i % 30 === 29 ? 400 : 0))
      expect(T0 + 39_700 - clock.axisEnd(39_700)!).toBeLessThan(400 + 60)
    })
  })
})
