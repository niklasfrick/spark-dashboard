import { describe, expect, it } from 'vitest'
import { makeReading } from '@/test/readings'
import { nearest, readSeries, readingAt, setTag, tagPieces, writeValue } from './readout'

const points = (...seconds: number[]) =>
  seconds.map((second) => ({ timestamp: second * 1000, value: second }))

describe('the reading at a time', () => {
  const data = points(0, 1, 2, 3, 20, 21, 22)

  it('is the nearest one', () => {
    expect(nearest(data, 1600)?.value).toBe(2)
    expect(nearest(data, 1400)?.value).toBe(1)
    expect(nearest(data, -500)?.value).toBe(0)
    expect(nearest([], 0)).toBeUndefined()
  })

  it('is none in a gap, before the first and after the last', () => {
    expect(readingAt(data, 2900)?.value).toBe(3)
    expect(readingAt(data, 10_000)).toBeUndefined()
    expect(readingAt(data, -3000)).toBeUndefined()
    expect(readingAt(data, 30_000)).toBeUndefined()
  })

  it('names the series only where there are several', () => {
    const gpu = { reading: makeReading({ label: 'GPU' }), data }
    const cpu = { reading: makeReading({ label: 'CPU' }), data: points(1) }
    expect(readSeries([gpu], 100, 100)(2000)).toEqual([
      { label: null, value: 2, unit: 'percent', y: 98 },
    ])
    expect(readSeries([gpu, cpu], 100, 100)(20_000).map(({ label }) => label)).toEqual(['GPU'])
  })
})

describe('a tag', () => {
  const value = (label: string | null, of: number, unit: 'percent' | 'ms' = 'percent') => ({
    label,
    value: of,
    unit,
    y: null,
  })

  it('says the time and the unit on the chart being read, the value on the others', () => {
    const [time, reading] = tagPieces([value(null, 45)], 1_700_000_000_000)
    expect(time[0]).toMatch(/^\d\d:\d\d:\d\d$/)
    expect(reading).toEqual([null, '45 %'])
    expect(tagPieces([value(null, 45)], null)).toEqual([[null, '45']])
  })

  it('keeps a unit that changes with its value, and says a shared one once', () => {
    expect(writeValue(2880, 'ms')).toMatch(/ s$/)
    const pieces = tagPieces([value('p50', 146, 'ms'), value('p95', 275, 'ms')], null)
    expect(pieces).toEqual([
      ['p50', '146'],
      ['p95', '275 ms'],
    ])
  })

  it('wraps to the room it has, and never between a name and its value', () => {
    const pieces = tagPieces([value('GPU', 25), value('CPU', 16), value('Cache', 38)], null)
    const wide = setTag(pieces, 1000)
    expect(wide.lines).toBe(1)
    const narrow = setTag(pieces, wide.width - 1)
    expect(narrow.lines).toBe(2)
    expect(narrow.width).toBeLessThan(wide.width)
    expect(narrow.words.filter(({ line }) => line === 1).map(({ text }) => text)).toEqual([
      'Cache',
      '38',
    ])
  })
})
