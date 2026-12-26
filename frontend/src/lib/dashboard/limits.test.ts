import { describe, expect, it } from 'vitest'
import { limitState } from './limits'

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

  it('reads limits that lie below the value', () => {
    const goodput = { warning: 99, critical: 90, below: true }
    expect(limitState(samples([99, 99, 99, 99, 99]), goodput)).toBeNull()
    expect(limitState(samples([98, 98, 98, 98, 98]), goodput)?.level).toBe('warning')
    expect(limitState(samples([98, 89, 89, 89, 89, 89]), goodput)?.level).toBe('critical')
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
