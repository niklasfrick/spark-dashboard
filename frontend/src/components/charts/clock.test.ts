import { describe, expect, it } from 'vitest'
import { clockTicks, timeDomain } from './clock'

const MINUTE = 60_000
const T = Date.UTC(2026, 11, 26, 12, 11, 52)

describe('the time the axis shows', () => {
  it('is all the history there is, until that is the window', () => {
    expect(timeDomain(T, T - 2 * MINUTE, 5 * MINUTE)).toEqual([T - 2 * MINUTE, T])
    expect(timeDomain(T, T - 9 * MINUTE, 5 * MINUTE)).toEqual([T - 5 * MINUTE, T])
  })

  it('is ten seconds at least', () => {
    expect(timeDomain(T, T - 500, 5 * MINUTE)).toEqual([T - 10_000, T])
  })
})

describe('the clock’s marks', () => {
  const minutes = (width: number, window: number) =>
    clockTicks([T - window, T], width).map((t) => new Date(t).getUTCMinutes())

  it('stand on every whole minute with room for it', () => {
    expect(minutes(300, 5 * MINUTE)).toEqual([7, 8, 9, 10, 11, 12])
  })

  it('thin out as the minutes narrow', () => {
    expect(minutes(200, 5 * MINUTE)).toEqual([8, 10, 12])
    expect(minutes(250, 15 * MINUTE)).toEqual([0, 5, 10, 15])
  })
})
