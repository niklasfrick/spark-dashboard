import { describe, expect, it } from 'vitest'
import { makeReading } from '@/test/readings'
import { longestText, readingText } from './figure'
import { countWidth, countsInFull } from './fullTotals'

const total = makeReading({ unit: 'tokens', max: null, charted: false })
const reading = (value: number) => ({ ...total, now: { state: 'value', value } as const })

describe('totals in a line', () => {
  const written = (width: number, value: number) =>
    countsInFull([reading(value)], width).map((one) => readingText(one).value)
  const least = countWidth(total)
  const roomFor = (fullTo: number) => countWidth({ ...total, fullTo })

  it('stand in full where nine digits fit, and compact in less', () => {
    const room = roomFor(999_999_999)
    expect(written(room, 0)).toEqual(['0'])
    expect(written(room, 950)).toEqual(['950'])
    expect(written(room, 4_589_351)).toEqual(['4,589,351'])
    expect(written(room - 1, 4_589_351)).toEqual(['4.6M'])
    expect(written(least, 4_589_351)).toEqual(['4.6M'])
  })

  it.each([
    [999_999_999, '999,999,999', '1B'],
    [9_999_999_999, '9,999,999,999', '10B'],
    [99_999_999_999, '99,999,999,999', '100B'],
    [999_999_999_999, '999,999,999,999', '1T'],
  ])('are compact again past %i, where no more digits fit', (last, full, compact) => {
    expect(written(roomFor(last), last)).toEqual([full])
    expect(written(roomFor(last), last + 1)).toEqual([compact])
  })

  it('have the same room whatever they read', () => {
    for (let width = least; width < 4 * least; width += 5) {
      const rooms = (...values: number[]) => countsInFull(values.map(reading), width).map(countWidth)
      expect(rooms(0, 2_000_000_000_000)).toEqual(rooms(4_589_351, 141_217_216))
      const [room] = countsInFull([total], width)
      for (let value = 999_999_999_999; value > 100; value *= 0.9) {
        const text = readingText({ ...room, now: { state: 'value', value: Math.round(value) } }).value
        expect(text.length, text).toBeLessThanOrEqual(longestText(room).value.length)
      }
    }
  })

  it('change no other number beside them', () => {
    const steps = makeReading({ unit: 'count', max: null, charted: false })
    const [shown, full] = countsInFull([steps, reading(4_589_351)], 1000)
    expect(readingText(full).value).toBe('4,589,351')
    expect(shown).toEqual(steps)
  })
})
