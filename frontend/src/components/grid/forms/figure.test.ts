import { describe, expect, it } from 'vitest'
import type { Unit } from '@/lib/dashboard/descriptions'
import { formatReading } from '@/lib/format'
import { makeReading } from '@/test/readings'
import { longestText, reservedWidth } from './figure'

const GIB = 1024 ** 3
const DAY_MS = 24 * 3600 * 1000

describe('the room of a value', () => {
  /** What a machine or an engine can read, at most. */
  it.each([
    ['percent', null, 100],
    ['percent-tenths', null, 100],
    ['percent-tenths', 100, 100],
    ['percent-hundredths', null, 100],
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
