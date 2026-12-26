import { describe, expect, it } from 'vitest'
import { bandOf, binned, cellLength, columnLength } from './bins'

const MINUTE = 60_000
/** Ten past the hour, on the dot. */
const T = Date.UTC(2026, 11, 26, 12, 10)
const readings = (count: number, from = T) =>
  Array.from({ length: count }, (_, i) => ({ timestamp: from + i * 500, value: (i * 31) % 17 }))

describe('slices on the clock', () => {
  it('start on whole multiples of their length, wherever the data starts', () => {
    const bins = binned(readings(100, T + 3500), 10_000)
    expect(bins.map(({ start }) => start - T)).toEqual([0, 10_000, 20_000, 30_000, 40_000, 50_000])
  })

  it('hold the mean of their readings', () => {
    const data = [10, 20, 30].map((value, i) => ({ timestamp: T + i * 500, value }))
    expect(binned(data, 2000)).toEqual([{ start: T, mean: 20 }])
  })

  it('never change once closed', () => {
    const data = readings(600)
    const earlier = binned(data.slice(0, 430), 10_000).slice(0, -1)
    expect(binned(data, 10_000).slice(0, earlier.length)).toEqual(earlier)
  })

  it('are missing where the data is', () => {
    const data = [...readings(20), ...readings(20, T + MINUTE)]
    expect(binned(data, 10_000).map(({ start }) => start - T)).toEqual([0, MINUTE])
  })
})

describe('how long a slice is', () => {
  it('is the shortest that is wide enough', () => {
    expect(columnLength(6600)).toBe(10_000)
    expect(columnLength(0)).toBe(2000)
    expect(cellLength(5500)).toBe(6000)
  })

  it('is a minute at most', () => {
    expect(columnLength(90_000)).toBe(MINUTE)
  })
})

it('puts a value in the step it has reached', () => {
  const bands = [20, 40, 60, 80]
  expect([0, 19.9, 20, 79, 80, 100].map((value) => bandOf(value, bands))).toEqual([1, 1, 2, 4, 5, 5])
})
