import { describe, expect, it } from 'vitest'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { makeReading } from '@/test/readings'
import { FIGURE_MIN_PX, figureFits, longestText, readingText } from './figure'
import { oneFigure, severalFigures } from './figureLayout'
import { countWidth, countsInFull, valuesInFull } from './fullTotals'
import { tableLayout } from './tableLayout'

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

describe('totals in a figure', () => {
  const rate = makeReading({ unit: 'tokens-per-sec', max: null })
  const shares = Array.from({ length: 3 }, () => makeReading())
  const at = (width: number, readings: SeriesReading[], height = 240) => {
    const box = { size: { width, height }, panel: { width: width + 24, height: height + 60 } }
    const layout = readings.length > 1 ? severalFigures : oneFigure
    const shown = valuesInFull('figure', { readings, ...box })
    return {
      texts: shown.map((one) => readingText(one).value),
      now: layout({ readings: shown, ...box }),
      compact: layout({ readings, ...box }),
    }
  }

  it('make the figure smaller, as large as nine digits fit, and no smaller for more', () => {
    const fits = (fullTo: number, size: number, width: number) =>
      figureFits({ ...total, fullTo }, size, width, 0.28)
    // 44 % of the panel's height, which no figure is over.
    const tallest = 132
    const seen = new Set<string>()
    for (let width = 340; width < 1600; width += 10) {
      const { texts, now } = at(width, [reading(1_000_000_000)])
      seen.add(texts[0])
      expect(fits(999_999_999, now.figure, width), `${width} px`).toBe(true)
      expect(now.figure === tallest || !fits(999_999_999, now.figure + 4, width)).toBe(true)
      expect(texts).toEqual([fits(9_999_999_999, now.figure, width) ? '1,000,000,000' : '1B'])
    }
    expect([...seen].sort()).toEqual(['1,000,000,000', '1B'])
    expect(at(500, [reading(4_589_351)]).texts).toEqual(['4,589,351'])
    expect(at(1600, [reading(999_999_999_999)]).texts).toEqual(['999,999,999,999'])
  })

  it('leave it as it was where they would take it under its least size', () => {
    for (let width = 60; width < 700; width += 4) {
      const { texts, now, compact } = at(width, [reading(4_589_351)])
      if (texts[0] === '4.6M') expect(now).toEqual(compact)
      else expect(now.figure).toBeGreaterThanOrEqual(FIGURE_MIN_PX)
    }
    expect(at(60, [reading(4_589_351)]).texts).toEqual(['4.6M'])
    expect(at(700, [reading(4_589_351)]).texts).toEqual(['4,589,351'])
  })

  it('share one size with the others, in the grid those have without them', () => {
    const several = [rate, ...shares, reading(4_589_351)]
    const seen = new Set<string>()
    for (let width = 200; width < 1600; width += 10) {
      const { texts, now, compact } = at(width, several)
      seen.add(texts[4])
      expect([now.columns, texts.slice(0, 4)]).toEqual([compact.columns, ['42.0', '42', '42', '42']])
      if (texts[4] === '4.6M') expect(now).toEqual(compact)
      else expect(now.figure).toBeGreaterThanOrEqual(Math.min(FIGURE_MIN_PX, compact.figure))
    }
    expect([...seen].sort()).toEqual(['4,589,351', '4.6M'])
  })

  it('have the same size whatever they read', () => {
    for (let width = 100; width < 900; width += 20) {
      const sizes = [0, 4_589_351, 999_999_999_999, 2_000_000_000_000].map(
        (value) => at(width, [rate, reading(value)]).now,
      )
      expect(new Set(sizes.map((size) => JSON.stringify(size))).size, `${width} px`).toBe(1)
    }
  })
})

describe('totals in a table', () => {
  const rate = makeReading({ unit: 'tokens-per-sec', max: null })
  const readings = [rate, { ...reading(4_589_351), label: 'Generated', history: null, color: 2 as const }]
  const at = (width: number, height = 240) => {
    const box = { size: { width, height }, panel: { width: width + 24, height: height + 60 } }
    const shown = valuesInFull('table', { readings, ...box })
    const layout = (some: readonly SeriesReading[]) => {
      const { widths, empty, unitless, ...rest } = tableLayout({ readings: some, ...box })
      return { ...rest, units: some.map(unitless), taken: widths.values, empty, stats: widths.stats }
    }
    return { text: readingText(shown[1]).value, now: layout(shown), compact: layout(readings) }
  }

  it('take the width no column needs, and change nothing else', () => {
    const seen = new Set<string>()
    for (const height of [50, 100, 240, 500]) {
      for (let width = 70; width < 900; width += 6) {
        const { text, now, compact } = at(width, height)
        seen.add(`${now.size.name} ${text}`)
        const { taken, empty, ...rest } = now
        const { taken: before, empty: spare, ...others } = compact
        expect(rest, `${width} x ${height}`).toEqual(others)
        if (now.size.name !== 'stacked') expect(taken + empty).toBeCloseTo(before + spare)
        expect(now.size.name === 'stacked' || empty >= 0).toBe(true)
      }
    }
    // A large table always has the width.
    expect([...seen].sort()).toEqual([
      'compact 4,589,351',
      'compact 4.6M',
      'large 4,589,351',
      'regular 4,589,351',
      'regular 4.6M',
      'stacked 4,589,351',
      'stacked 4.6M',
    ])
  })
})

it('no other form has a total in it', () => {
  const readings = [makeReading()]
  const size = { width: 400, height: 200 }
  expect(valuesInFull('gauge', { readings, size, panel: size })).toBe(readings)
})
