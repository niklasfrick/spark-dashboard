import { describe, expect, it } from 'vitest'
import { heatLayout, namesLimits, overlayLayout, plotLayout, rowsLayout } from './layout'

const SCALE_PX = 24

describe('what a plot sheds as its box gets smaller', () => {
  it('is the limits’ names, then the clock, then the numbers', () => {
    const at = (width: number, height: number) => {
      const { numbers, clock } = plotLayout({ width, height }, SCALE_PX)
      return { names: namesLimits({ width, height }), clock, numbers }
    }
    expect(at(600, 300)).toEqual({ names: true, clock: true, numbers: true })
    expect(at(270, 180)).toEqual({ names: false, clock: true, numbers: true })
    expect(at(270, 70)).toEqual({ names: false, clock: false, numbers: true })
    expect(at(130, 50)).toEqual({ names: false, clock: false, numbers: false })
  })

  it('leaves the plot the room of what is gone', () => {
    expect(plotLayout({ width: 130, height: 50 }, SCALE_PX).plot).toEqual({
      left: 0,
      right: 118,
      height: 50,
    })
  })
})

it('gives several lines their scale at the left and their names at the right', () => {
  const { plot } = overlayLayout({ width: 400, height: 200 }, SCALE_PX, 60)
  expect(plot.left).toBeGreaterThan(SCALE_PX)
  expect(400 - plot.right).toBeGreaterThan(60)
})

it('gives the lines the room of names that stand elsewhere', () => {
  expect(overlayLayout({ width: 200, height: 100 }, SCALE_PX, 0).plot.right).toBe(200)
})

describe('rows', () => {
  const needs = (count: number, inline = 90, plated = false) => ({
    count,
    inline,
    value: (size: number) => size * 3,
    plated,
  })

  it('write a value under its name, as large as the row and its column allow', () => {
    const tall = rowsLayout({ width: 600, height: 300 }, needs(3), SCALE_PX)
    expect(tall).toMatchObject({ under: true, numbers: true, figure: 26 })
    const low = rowsLayout({ width: 600, height: 210 }, needs(5), SCALE_PX)
    expect(low).toMatchObject({ under: true, figure: 16 })
  })

  it('keep the plate of a state off the name, with a smaller value if need be', () => {
    const size = { width: 600, height: 156 }
    expect(rowsLayout(size, needs(3), SCALE_PX)).toMatchObject({ under: true, figure: 20 })
    expect(rowsLayout(size, needs(3, 90, true), SCALE_PX)).toMatchObject({ under: true, figure: 16 })
  })

  it('write it beside the name when they get too low, in a column wide enough for both', () => {
    const { under, numbers, names, plot } = rowsLayout(
      { width: 280, height: 160 },
      needs(5, 110),
      SCALE_PX,
    )
    expect({ under, numbers }).toEqual({ under: false, numbers: false })
    expect(names).toBeGreaterThanOrEqual(110)
    expect(plot.left).toBeGreaterThan(names)
  })

  it('keep a name whole beside its value, and drop the numbers for the plot first', () => {
    const wide = { width: 280, height: 160 }
    expect(rowsLayout(wide, needs(5, 190), SCALE_PX).names).toBeGreaterThanOrEqual(190)

    const narrow = rowsLayout({ width: 180, height: 300 }, needs(3), 60)
    expect(narrow.numbers).toBe(false)
    expect(narrow.plot.right - narrow.plot.left).toBeGreaterThanOrEqual(60)
  })

  it('fit the box together with their clock', () => {
    const { rowHeight } = rowsLayout({ width: 280, height: 160 }, needs(5), SCALE_PX)
    expect(rowHeight * 5 + 18).toBeLessThanOrEqual(160)
  })
})

it('numbers fewer rows of a heatmap the lower they are', () => {
  const numbered = (height: number) => heatLayout({ width: 400, height }, 20).numbered
  expect([numbered(300), numbered(200), numbered(120)]).toEqual([1, 2, 5])
  expect(heatLayout({ width: 150, height: 60 }, 20)).toMatchObject({
    numbered: 0,
    key: false,
    clock: false,
  })
})
