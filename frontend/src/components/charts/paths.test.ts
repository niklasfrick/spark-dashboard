import { describe, expect, it } from 'vitest'
import type { Run } from './line'
import { acrossOf, betweenPath, boxesPath, excessPath, linePath } from './paths'

const HOUR = 3_600_000
const T0 = 472_000 * HOUR
const across = { origin: T0, pxPerMs: 0.01 }
const y = (value: number) => 100 - value

const run = (from: number, ...values: number[]): Run =>
  values.map((value, i) => ({ t: T0 + (from + i) * 1000, value, lo: value - 1, hi: value + 1 }))

it('counts time from the hour, so that marks stay as they were drawn while it lasts', () => {
  const early = acrossOf([T0 + 5000, T0 + 305_000], 300)
  const later = acrossOf([T0 + 65_000, T0 + 365_000], 300)
  expect(early).toEqual({ origin: T0, pxPerMs: 0.001 })
  expect(later).toEqual(early)
})

describe('a line', () => {
  it('breaks at a gap', () => {
    expect(linePath([run(0, 10, 20), run(9, 30, 40)], across, y)).toBe(
      'M0.000 90.00L1.000 80.00M9.000 70.00L10.000 60.00',
    )
  })

  it('shows a reading on its own as a dot', () => {
    expect(linePath([run(3, 10)], across, y)).toBe('M3.000 90.00h0')
  })
})

it('closes the ground between two heights of a run', () => {
  const envelope = betweenPath([run(0, 10, 20)], across, ({ hi }) => y(hi), ({ lo }) => y(lo))
  expect(envelope).toBe('M0.000 89.00L1.000 79.00L1.000 81.00L0.000 91.00Z')
})

it('stands an excess on its limit', () => {
  const stretch = [
    { t: T0, value: 70 },
    { t: T0 + 1000, value: 90 },
  ]
  expect(excessPath([stretch], across, y, 70)).toBe('M0.000 30.00L0.000 30.00L1.000 10.00L1.000 30.00Z')
})

it('leaves the same gap in px between two boxes, however wide they are', () => {
  const box = boxesPath([{ start: T0, mean: 40 }], 10_000, 2, across, ({ mean }) => y(mean), () => 100)
  // One px on each side is a tenth of a second at a hundredth of a px a ms.
  expect(box).toBe('M0.100 60.00H9.900V100.00H0.100Z')
})
