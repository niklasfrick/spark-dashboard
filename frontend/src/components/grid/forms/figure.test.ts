import { describe, expect, it } from 'vitest'
import type { Unit } from '@/lib/dashboard/descriptions'
import { formatReading } from '@/lib/format'
import { makeReading } from '@/test/readings'
import { longestText, readingText, reservedWidth, withFullTotals } from './figure'

const GIB = 1024 ** 3
const DAY_MS = 24 * 3600 * 1000

describe('the room of a value', () => {
  /** What a machine or an engine can read, at most. */
  it.each([
    ['percent', null, 100],
    ['percent-tenths', null, 100],
    ['percent-tenths', 100, 100],
    ['celsius', null, 150],
    ['watts', null, 999],
    ['watts', 1200, 1200],
    ['mhz', null, 9999],
    ['bytes', null, 4096 * GIB],
    ['bytes', 128 * GIB, 128 * GIB],
    ['bytes', 1024 * GIB, 1024 * GIB],
    ['bytes-per-sec', null, 900 * GIB],
    ['mib', null, 999 * 1024],
    ['tokens-per-sec', null, 999_999],
    ['tokens', null, 999e6],
    ['ms', null, DAY_MS / 24],
    ['count', null, 9999],
    ['count', 3072, 3072],
    ['per-step', null, 999],
    ['tokens-per-draft', null, 99],
  ] as const satisfies [Unit, number | null, number][])(
    'holds every number and unit of %s, out of %s',
    (unit, max, most) => {
      const longest = longestText({ unit, max, charted: true })
      for (let share = 1; share > 1e-7; share *= 0.97) {
        const text = formatReading(most * share, unit, max)
        expect(text.value.length, text.value).toBeLessThanOrEqual(longest.value.length)
        expect(text.unit.length, text.unit).toBeLessThanOrEqual(longest.unit.length)
      }
    },
  )

  it('is the same with a value and with words in its place', () => {
    const rate = makeReading({ unit: 'bytes-per-sec', max: null, awaited: true })
    const at = (now: typeof rate.now) => reservedWidth({ ...rate, now }, 20)
    expect(at({ state: 'pending' })).toBe(at({ state: 'value', value: 3 }))
  })
})

describe('a token total in full', () => {
  const total = makeReading({ unit: 'tokens', max: null, charted: false })
  const reading = (value: number) => ({ ...total, now: { state: 'value', value } as const })
  const rate = makeReading({ unit: 'tokens-per-sec', max: null })
  /** The totals in a line of this width at 14 px. */
  const inLine = (width: number, ...values: number[]) =>
    withFullTotals([rate, ...values.map(reading)], (longer) =>
      longer.slice(1).reduce((sum, one) => sum + reservedWidth(one, 14), 0) <= width,
    )
  const written = (width: number, ...values: number[]) =>
    inLine(width, ...values).slice(1).map((one) => readingText(one).value)
  const least = reservedWidth(total, 14)
  const roomFor = (fullTo: number) => reservedWidth({ ...total, fullTo }, 14)

  it('stands where nine digits fit, and is compact in less', () => {
    const room = roomFor(999_999_999)
    expect(written(room, 0, 950)).toEqual(['0', '950'])
    expect(written(room, 4_589_351)).toEqual(['4,589,351'])
    expect(written(room - 1, 4_589_351)).toEqual(['4.6M'])
    expect(written(least, 4_589_351)).toEqual(['4.6M'])
  })

  it.each([
    [999_999_999, '999,999,999', '1B'],
    [9_999_999_999, '9,999,999,999', '10B'],
    [99_999_999_999, '99,999,999,999', '100B'],
    [999_999_999_999, '999,999,999,999', '1T'],
  ])('is compact again past %i, where no more digits fit', (last, full, compact) => {
    expect(written(roomFor(last), last)).toEqual([full])
    expect(written(roomFor(last), last + 1)).toEqual([compact])
  })

  it('has the same room whatever it reads', () => {
    for (let width = least; width < 4 * least; width += 5) {
      const rooms = (...values: number[]) => inLine(width, ...values).map((one) => reservedWidth(one, 14))
      expect(rooms(0, 2_000_000_000_000)).toEqual(rooms(4_589_351, 141_217_216))
      const [, room] = inLine(width, 0)
      for (let value = 999_999_999_999; value > 100; value *= 0.9) {
        const text = readingText({ ...room, now: { state: 'value', value: Math.round(value) } }).value
        expect(text.length, text).toBeLessThanOrEqual(longestText(room).value.length)
      }
    }
  })

  it('changes no other number', () => {
    const [shown, full] = inLine(1000, 4_589_351)
    expect(readingText(full).value).toBe('4,589,351')
    expect(shown).toEqual(rate)
  })
})
