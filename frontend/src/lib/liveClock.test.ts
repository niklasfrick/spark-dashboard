import { describe, expect, it } from 'vitest'
import { LiveClock } from './liveClock'

const T0 = 1_700_000_000_000

describe('LiveClock', () => {
  it('has no axis before the first sample', () => {
    expect(new LiveClock().axisEnd(0)).toBeNull()
  })

  it('runs at page speed and is not moved by a sample that lands late', () => {
    const clock = new LiveClock()
    for (let i = 0; i < 5; i++) clock.observe(T0 + i * 1000, i * 1000)
    const before = clock.axisEnd(4500)!

    // Due at 5000, landed at 5400: the axis carries on as if it had not,
    // give or take the millisecond a second it creeps to follow drift.
    clock.observe(T0 + 5000, 5400)
    expect(Math.abs(clock.axisEnd(5500)! - before - 1000)).toBeLessThan(2)
  })

  it('ends one interval plus a margin behind the newest sample', () => {
    const clock = new LiveClock()
    for (let i = 0; i < 5; i++) clock.observe(T0 + i * 2000, i * 2000)
    const lag = T0 + 8000 - clock.axisEnd(8000)!
    expect(lag).toBeGreaterThan(2000)
    expect(lag).toBeLessThan(2500)
  })

  it('starts over when the backend clock jumps back', () => {
    const clock = new LiveClock()
    for (let i = 0; i < 5; i++) clock.observe(T0 + i * 1000, i * 1000)
    // The next sample is stamped a minute earlier than the sequence says.
    clock.observe(T0 + 5000 - 60_000, 5000)
    expect(T0 + 5000 - 60_000 - clock.axisEnd(5000)!).toBeLessThan(2000)
  })
})
