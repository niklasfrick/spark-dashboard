import { describe, expect, it } from 'vitest'
import { valueAt } from './track'

const track = [
  { t: 0, value: 10 },
  { t: 100, value: 20 },
  { t: 200, value: 0 },
]

describe('the value of a track at a time', () => {
  it('goes evenly from point to point, and holds beyond both ends', () => {
    expect([-50, 0, 50, 100, 150, 200, Infinity].map((t) => valueAt(track, t))).toEqual([
      10, 10, 15, 20, 10, 0, 0,
    ])
  })

  it('is nothing without a point', () => {
    expect(valueAt([], 5)).toBe(0)
  })
})
