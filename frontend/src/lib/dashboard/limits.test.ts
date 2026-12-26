import { describe, expect, it } from 'vitest'
import {
  excursions,
  excursionSentence,
  formatHeld,
  missedTarget,
  limitState,
} from './limits'
import { makeReading } from '@/test/readings'

const LIMITS = { warning: 80, critical: 95 }

/** One sample every half second from `start`. */
const samples = (values: number[], start = 10_000) =>
  values.map((value, i) => ({ timestamp: start + i * 500, value }))

describe('limitState', () => {
  it('has no state inside the limits', () => {
    expect(limitState(samples([50, 60, 79.9]), LIMITS)).toBeNull()
  })

  it('starts after two seconds beyond the limit, and dates it from the first sample', () => {
    expect(limitState(samples([50, 80, 81, 82, 83]), LIMITS)).toBeNull()
    expect(limitState(samples([50, 80, 81, 82, 83, 84]), LIMITS)).toEqual({
      level: 'warning',
      since: 10_500,
    })
  })

  it('ignores a spike, however high', () => {
    expect(limitState(samples([50, 50, 50, 100]), LIMITS)).toBeNull()
  })

  it('ends with the first sample inside', () => {
    expect(limitState(samples([90, 90, 90, 90, 90, 79]), LIMITS)).toBeNull()
  })

  it('counts only the newest run', () => {
    expect(limitState(samples([90, 90, 90, 90, 90, 50, 90, 90]), LIMITS)).toBeNull()
  })

  it('ends at a gap in the data, about which nothing is known', () => {
    const spike = samples([40, 40, 40, 96])
    const after = 610_000
    expect(limitState([...spike, ...samples([96], after)], LIMITS)).toBeNull()
    expect(limitState([...spike, ...samples([96, 96, 96, 96, 96], after)], LIMITS)).toEqual({
      level: 'critical',
      since: after,
    })
    // As few readings as a page can have around one.
    expect(limitState([...samples([40, 96]), ...samples([96], after)], LIMITS)).toBeNull()
  })

  it('holds over a poll or two that came late', () => {
    const late = [...samples([90, 90, 90]), ...samples([90, 90, 90], 12_500)]
    expect(limitState(late, LIMITS)).toEqual({ level: 'warning', since: 10_000 })
  })

  it('holds each level for itself, so a warning turns critical two seconds in', () => {
    const warm = [90, 90, 90, 90, 90]
    expect(limitState(samples([...warm, 96, 97]), LIMITS)).toEqual({
      level: 'warning',
      since: 10_000,
    })
    expect(limitState(samples([...warm, 95, 96, 97, 98, 99]), LIMITS)).toEqual({
      level: 'critical',
      since: 12_500,
    })
  })

  it('takes a value without a history at once, and does not say since when', () => {
    expect(limitState([], LIMITS, 96)).toEqual({ level: 'critical', since: null })
    expect(limitState([], LIMITS, 80)).toEqual({ level: 'warning', since: null })
    expect(limitState([], LIMITS, 79)).toBeNull()
    expect(limitState([], LIMITS, null)).toBeNull()
    expect(limitState([], LIMITS)).toBeNull()
  })

  it('lets the history speak where there is one', () => {
    expect(limitState(samples([50, 50]), LIMITS, 99)).toBeNull()
  })
})

describe('excursions', () => {
  const limits = { warning: 70, critical: 90 }
  const held = (value: number) => [0, 1000, 2000].map((timestamp) => ({ timestamp, value }))
  const reading = (id: string, value: number) =>
    makeReading({ id, limits, history: id, now: { state: 'value', value } })
  const history = { calm: held(20), warm: held(75), hot: held(95) }
  const read = (key: string) => history[key as keyof typeof history]

  it('lists what is outside its limits, worst first', () => {
    const found = excursions([reading('calm', 20), reading('warm', 75), reading('hot', 95)], read)
    expect(found.map(({ reading: { id }, state }) => [id, state.level])).toEqual([
      ['hot', 'critical'],
      ['warm', 'warning'],
    ])
  })

  it('takes a value without a history at its word, and a silent one at none', () => {
    const now = makeReading({ limits, history: null, now: { state: 'value', value: 75 } })
    expect(excursions([now], read)).toHaveLength(1)

    const silent = makeReading({ limits, history: 'hot', now: { state: 'pending' } })
    expect(excursions([silent], read)).toEqual([])
  })
})

describe('excursionSentence', () => {
  const sentence = (
    over: Parameters<typeof makeReading>[0],
    level: 'warning' | 'critical',
    named = false,
  ) => excursionSentence({ reading: makeReading(over), state: { level, since: null } }, named)

  it.each([
    ['Above 70 °C', { unit: 'celsius', limits: { warning: 70, critical: 85 } }, 'warning', false],
    ['Critical, above 85 °C', { unit: 'celsius', limits: { warning: 70, critical: 85 } }, 'critical', false],
    ['KV cache above 70 %', { label: 'KV cache', limits: { warning: 70, critical: 90 } }, 'warning', true],
    ['KV cache critical, above 90 %', { label: 'KV cache', limits: { warning: 70, critical: 90 } }, 'critical', true],
    // A count is its own news.
    [
      'Critical, 2 swapped',
      { label: 'Swapped', unit: 'count', limits: { warning: 1, critical: 1 }, now: { state: 'value', value: 2 } },
      'critical',
      true,
    ],
  ] as const)('%s', (words, over, level, named) => {
    expect(sentence(over, level, named)).toBe(words)
  })
})

describe('missedTarget', () => {
  const goodput = (label: string, value: number | null) =>
    makeReading({
      label,
      unit: 'percent-tenths',
      now: value === null ? { state: 'pending' } : { state: 'value', value },
      targets: [90, 99],
    })

  it('names the worst miss, the first of two alike', () => {
    const misses = [goodput('TTFT', 98), goodput('Combined', 80.2), goodput('E2E', 80.2)]
    expect(missedTarget(misses)).toBe('Combined is below 90 %')
    expect(missedTarget(misses.slice(0, 1))).toBe('TTFT is below 99 %')
  })

  it('has nothing to say of a value on its targets, or of none yet', () => {
    expect(missedTarget([goodput('Combined', 99), goodput('TTFT', null)])).toBeNull()
  })

  it('is not a state', () => {
    expect(excursions([goodput('Combined', 10)], () => [])).toEqual([])
  })
})

describe('formatHeld', () => {
  it.each([
    [4_000, '4 s'],
    [91_000, '1 min 31 s'],
    [120_000, '2 min 00 s'],
    // No sample is kept from before then.
    [905_000, 'over 15 min'],
  ])('%i ms is %s', (ms, words) => {
    expect(formatHeld(ms)).toBe(words)
  })
})
