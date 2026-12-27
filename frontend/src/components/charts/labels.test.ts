import { describe, expect, it } from 'vitest'
import { fromTheTop, NOTE_HEIGHT, placeNames, placeNote } from './labels'

describe('names at the ends of lines', () => {
  it('stand at their own line’s end where they are clear of each other', () => {
    expect(placeNames([100, 20, 60], 200, [1, 2, 0])).toEqual([100, 20, 60])
  })

  it('move apart when they would touch, in the order of their lines', () => {
    const placed = placeNames([50, 52, 48], 200, [2, 0, 1])
    expect(placed[2]).toBeLessThan(placed[0])
    expect(placed[0]).toBeLessThan(placed[1])
    expect(placed[0] - placed[2]).toBeGreaterThanOrEqual(14)
    expect(placed[1] - placed[0]).toBeGreaterThanOrEqual(14)
  })

  it('stay on the plot when the lines end at its bottom', () => {
    const placed = placeNames([199, 200, 198], 200, [2, 0, 1])
    expect(Math.max(...placed)).toBeLessThanOrEqual(196)
    expect(new Set(placed).size).toBe(3)
  })
})

describe('the order of names', () => {
  it('is that of their lines', () => {
    expect(fromTheTop([100, 20, 60], [0, 1, 2])).toEqual([1, 2, 0])
    expect(fromTheTop([100, 60, 20], [0, 1, 2])).toEqual([2, 1, 0])
  })

  it('stays as it was while two lines are level', () => {
    expect(fromTheTop([200, 199], [0, 1])).toEqual([0, 1])
    expect(fromTheTop([200, 199], [1, 0])).toEqual([1, 0])
    expect(fromTheTop([199, 200], [1, 0])).toEqual([1, 0])
    expect(fromTheTop([200, 190], [0, 1])).toEqual([1, 0])
  })
})

describe('the peak’s note', () => {
  const plot = { left: 0, right: 400, height: 200 }
  /** A line with one spike, `half` px to each side of `x`. */
  const spike = (x: number, half = 6) =>
    [0, x - half, x, x + half, 400].map((at) => ({
      x: at,
      top: at === x ? 60 : 150,
      bottom: at === x ? 60 : 150,
    }))

  it('stands above its ring', () => {
    expect(placeNote({ x: 200, y: 60 }, 100, plot, spike(200), false)).toEqual({ x: 150, y: 34 })
  })

  it('moves sideways at the plot’s edge rather than out of it', () => {
    const at = placeNote({ x: 390, y: 60 }, 100, plot, spike(390), false)
    expect(at!.x + 100).toBeLessThanOrEqual(398)
  })

  it('stands beside a peak at the top of the plot', () => {
    const line = spike(200).map((p) => (p.x === 200 ? { ...p, top: 2, bottom: 2 } : p))
    const at = placeNote({ x: 200, y: 2 }, 100, plot, line, true)
    expect(at!.y).toBeGreaterThanOrEqual(0)
    expect(at!.x + 100 < 200 || at!.x > 200).toBe(true)
  })

  it('goes below a wide peak near the plot’s side, as far in as it must', () => {
    const wide = Array.from({ length: 41 }, (_, i) => {
      const at = 5 + (i * 10 - 360) ** 2 / 200
      return { x: i * 10, top: at, bottom: at }
    })
    const at = placeNote({ x: 360, y: 5 }, 100, plot, wide, false)
    expect(at!.y).toBeGreaterThan(5)
    expect(at!.x + 100).toBeLessThanOrEqual(398)
  })

  it('is left out when the line leaves no room for it', () => {
    const wall = Array.from({ length: 41 }, (_, i) => ({ x: i * 10, top: 0, bottom: 200 }))
    expect(placeNote({ x: 200, y: 0 }, 100, plot, wall, false)).toBeNull()
  })

  it('never lies on a filled ground', () => {
    // No room above the ring, plenty below.
    const flat = [0, 400].map((x) => ({ x, top: 10, bottom: 10 }))
    const below = placeNote({ x: 200, y: 10 }, 100, plot, flat, false)
    expect(below!.y).toBeGreaterThan(10)
    expect(below!.y + NOTE_HEIGHT).toBeLessThanOrEqual(200)
    expect(placeNote({ x: 200, y: 10 }, 100, plot, flat, true)).toBeNull()
  })
})
