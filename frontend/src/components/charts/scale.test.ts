import { describe, expect, it } from 'vitest'
import { textWidth } from './labels'
import { labelsWidth, niceTop, placeTicks, scaleOf, yOf } from './scale'

const MIB = 1024 ** 2

describe('the top of a scale without a full scale', () => {
  it.each([
    [1195, 1500],
    [27, 30],
    [2.35, 3],
    [0.031, 0.04],
    [503, 600],
  ])('rounds a peak of %d up to %d', (peak, top) => {
    expect(niceTop(peak)).toBe(top)
  })

  it('leaves room above a peak that is a round number itself', () => {
    expect(niceTop(100)).toBe(150)
  })

  it('ends a count on an even number, so its half is a whole one', () => {
    for (let peak = 0; peak <= 200; peak++) expect(niceTop(peak, true) % 2).toBe(0)
  })

  it('has one for a series that has only read zero', () => {
    expect(niceTop(0)).toBe(1)
  })
})

describe('scaleOf', () => {
  const plain = { max: null, limits: null }
  const labels = (...args: Parameters<typeof scaleOf>) =>
    scaleOf(...args).ticks.map(({ label }) => label)

  it('labels zero, half and top', () => {
    expect(labels(1195, { ...plain, unit: 'tokens-per-sec' })).toEqual(['0', '750', '1,500'])
  })

  it('labels a zero alone while nothing has been higher', () => {
    for (const unit of ['tokens-per-sec', 'count', 'ms', 'bytes-per-sec'] as const) {
      expect(labels(0, { ...plain, unit }), unit).toEqual(['0'])
    }
    expect(labels(0, { unit: 'percent', max: 100, limits: null })).toEqual(['0', '50', '100'])
  })

  it('ends at the full scale where there is one', () => {
    expect(scaleOf(37, { unit: 'percent', max: 100, limits: null }).top).toBe(100)
  })

  it('labels zero and both limits instead where there are limits', () => {
    const { ticks } = scaleOf(37, {
      unit: 'watts',
      max: 300,
      limits: { warning: 240, critical: 285 },
    })
    expect(ticks).toEqual([
      { value: 0, label: '0' },
      { value: 240, label: '240', limit: 'warning' },
      { value: 285, label: '285', limit: 'critical' },
    ])
  })

  it('reaches a limit no reading has come near', () => {
    expect(scaleOf(3, { unit: 'count', max: null, limits: { warning: 20, critical: 40 } }).top)
      .toBeGreaterThan(40)
  })

  it('counts in the unit its peak is written in, and names it at the top', () => {
    const { top, ticks } = scaleOf(230 * MIB, { ...plain, unit: 'bytes-per-sec' })
    expect(top).toBe(300 * MIB)
    expect(ticks.map(({ label }) => label)).toEqual(['0', '150', '300 MB/s'])
    expect(labels(4450, { ...plain, unit: 'ms' })).toEqual(['0', '2.5', '5 s'])
    expect(labels(438, { ...plain, unit: 'ms' })).toEqual(['0', '250', '500'])
  })

  it('writes no label longer than the room that is kept for them', () => {
    const most = { 'tokens-per-sec': 1e6, count: 1e6, ms: 3.6e6, 'bytes-per-sec': 5e11 }
    for (const unit of ['tokens-per-sec', 'count', 'ms', 'bytes-per-sec'] as const) {
      const traits = { ...plain, unit }
      const room = labelsWidth(traits, { named: false })
      // From the least rate that is not written as 0.0.
      for (let peak = 0.05; peak < most[unit]; peak *= 1.07) {
        for (const label of labels(peak, traits)) {
          expect(textWidth(label), `${unit} ${label}`).toBeLessThanOrEqual(room)
        }
      }
    }
  })

  it('leaves the unit out where the full scale fixes it', () => {
    const total = 128 * 1024 ** 3
    expect(
      labels(0, {
        unit: 'bytes',
        max: total,
        limits: { warning: total * 0.8, critical: total * 0.95 },
      }),
    ).toEqual(['0', '102', '122'])
  })
})

describe('placing a scale’s labels', () => {
  const { top, ticks } = scaleOf(0, {
    unit: 'percent',
    max: 100,
    limits: { warning: 80, critical: 95 },
  })
  const at = (height: number) => placeTicks(ticks, yOf(top, height), height)
  const placed = (height: number) => at(height).map(({ value }) => value)

  it('keeps them all where there is room', () => {
    expect(placed(200)).toEqual([0, 80, 95])
  })

  it('moves two limits that would meet apart', () => {
    expect(placed(80)).toEqual([0, 80, 95])
    const [, warning, critical] = at(80)
    expect(warning.y - critical.y).toBe(14)
    expect(critical.y).toBeGreaterThanOrEqual(9)
  })

  it('drops the upper of two that would meet', () => {
    expect(placed(30)).toEqual([0, 80])
    expect(placed(12)).toEqual([0])
    const halves = scaleOf(80, { unit: 'percent', max: 100, limits: null })
    expect(placeTicks(halves.ticks, yOf(100, 30), 30).map(({ value }) => value)).toEqual([0, 100])
  })
})

it('holds a value beyond the scale at its end', () => {
  const y = yOf(300, 100)
  expect(y(310)).toBe(0)
  expect(y(-1)).toBe(100)
})
