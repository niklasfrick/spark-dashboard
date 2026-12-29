import { describe, expect, it } from 'vitest'
import type { ExpertActivity } from '@/types/metrics'
import {
  ExpertField,
  expertFacts,
  expertSentence,
  heatOf,
  honeycomb,
  type Honeycomb,
} from './expertActivity'
// The backend's own fixtures: the stats a Basalt v0.7.2 gave while it generated,
// 640 cells of one expert each, and the 576 sums of a later version, which are
// constructed (`src/engines/basalt.rs`).
import captured from '../../../src/engines/fixtures/basalt_metrics_generating.json?raw'
import constructed from '../../../src/engines/fixtures/basalt_experts_map_576.json?raw'

type Counts = Pick<ExpertActivity, 'routed' | 'recent'>
const SAMPLED: Counts = JSON.parse(captured).experts_map
const SUMMED: Counts = JSON.parse(constructed)

const activity = (over: Partial<ExpertActivity>): ExpertActivity => ({
  total: 4,
  cells: 'Summed',
  routed: [0, 0],
  recent: [0, 0],
  ...over,
})

describe('honeycomb', () => {
  /** The corners of a cell are inside the box, and no two cells touch. */
  function expectSound({ radius, centers }: Honeycomb, width: number, height: number) {
    const half = (radius * Math.sqrt(3)) / 2
    let nearest = Infinity
    for (const [i, [x, y]] of centers.entries()) {
      expect(x - half).toBeGreaterThanOrEqual(-1e-6)
      expect(x + half).toBeLessThanOrEqual(width + 1e-6)
      expect(y - radius).toBeGreaterThanOrEqual(-1e-6)
      expect(y + radius).toBeLessThanOrEqual(height + 1e-6)
      for (const [x2, y2] of centers.slice(i + 1)) {
        nearest = Math.min(nearest, Math.hypot(x2 - x, y2 - y))
      }
    }
    expect(nearest).toBeGreaterThan(2 * half)
  }

  it('has every cell of both formats inside its box and apart, at any size of a panel', () => {
    for (const cells of [1, 2, 7, 576, 640]) {
      for (const [width, height] of [
        [330, 200],
        [320, 140],
        [210, 60],
        [1400, 700],
        [90, 400],
      ]) {
        const comb = honeycomb(cells, width, height)!
        expect(comb.centers).toHaveLength(cells)
        expectSound(comb, width, height)
      }
    }
  })

  it('takes the number of columns that makes the cells largest', () => {
    // Three in a row are as wide as the box, and in two rows they would be
    // limited by its height.
    const rows = (width: number, height: number) =>
      new Set(honeycomb(3, width, height)!.centers.map(([, y]) => y)).size
    expect(rows(300, 100)).toBe(1)
    expect(rows(100, 300)).toBe(3)
  })

  it('shifts every other row by half a cell, so that the rows lock', () => {
    const { centers } = honeycomb(4, 100, 90)!
    const [[a], [b], [c]] = centers
    expect(centers[0][1]).toBe(centers[1][1])
    expect(c - a).toBeCloseTo((b - a) / 2)
  })

  it('is nothing without a box or a cell', () => {
    expect(honeycomb(576, 0, 0)).toBeNull()
    expect(honeycomb(0, 300, 200)).toBeNull()
  })
})

describe('heatOf', () => {
  const share = (heat: number[], of: (h: number) => boolean) => heat.filter(of).length / heat.length

  it('tells the few experts of a sample that are in use from the rest', () => {
    const heat = heatOf(SAMPLED.routed)
    // 47 of the 640 were looked up in that second.
    expect(heat.filter((h) => h > 0)).toHaveLength(47)
    expect(Math.max(...heat)).toBe(1)
  })

  it('tells busy sums from quiet ones, where every cell is looked up', () => {
    expect(Math.min(...SUMMED.routed)).toBeGreaterThan(0)
    const heat = heatOf(SUMMED.routed)
    expect(share(heat, (h) => h === 0)).toBeCloseTo(0.3, 1)
    expect(share(heat, (h) => h === 1)).toBeCloseTo(0.03, 1)
    expect(share(heat, (h) => h > 0 && h < 1)).toBeGreaterThan(0.5)
  })

  it('gives more lookups at least as much heat', () => {
    for (const { routed } of [SAMPLED, SUMMED]) {
      const byRate = heatOf(routed)
        .map((heat, i) => ({ heat, rate: routed[i] }))
        .sort((a, b) => a.rate - b.rate)
      for (let i = 1; i < byRate.length; i++) {
        expect(byRate[i].heat).toBeGreaterThanOrEqual(byRate[i - 1].heat)
      }
    }
  })

  it('leaves an idle map cold, and one with hardly a lookup lukewarm', () => {
    expect(heatOf([0, 0, 0])).toEqual([0, 0, 0])
    expect(heatOf([0, 0, 0, 0.5])).toEqual([0, 0, 0, 0.5])
  })
})

describe('ExpertField', () => {
  /** Never a spark. */
  const NONE = () => Infinity
  const BUSY = { routed: [0, 0, 10], recent: [0, 0, 0] }
  const IDLE = { routed: [0, 0, 0], recent: [0, 0, 0] }

  it('heats a busy cell up within a quarter of a second and cools it over seconds', () => {
    const field = new ExpertField(3)
    field.aim(BUSY)
    field.advance(0.25, NONE)
    expect(field.brightness(2)).toBeCloseTo(0.63, 2)
    expect(field.brightness(0)).toBe(0)

    field.advance(2, NONE)
    expect(field.brightness(2)).toBe(1)
    field.aim(IDLE)
    field.advance(0.25, NONE)
    expect(field.brightness(2)).toBeGreaterThan(0.8)
    field.advance(1.15, NONE)
    expect(field.brightness(2)).toBeCloseTo(0.37, 2)
  })

  it('moves the same way in many short frames as in one long one', () => {
    const [short, long] = [new ExpertField(3), new ExpertField(3)]
    for (const field of [short, long]) field.aim(BUSY)
    for (let i = 0; i < 20; i++) short.advance(0.01, NONE)
    long.advance(0.2, NONE)
    expect(short.brightness(2)).toBeCloseTo(long.brightness(2), 6)
  })

  it('goes on while experts are in use, and stops once all has cooled down', () => {
    const field = new ExpertField(3)
    field.aim(BUSY)
    for (let i = 0; i < 300; i++) expect(field.advance(0.1, NONE)).toBe(true)
    field.aim(IDLE)
    let seconds = 0
    while (field.advance(0.1, NONE)) seconds += 0.1
    expect(seconds).toBeGreaterThan(1.4)
    expect(seconds).toBeLessThan(15)
    expect([0, 1, 2].map((cell) => field.brightness(cell))).toEqual([0, 0, 0])
  })

  it('is still from the start on an idle engine', () => {
    const field = new ExpertField(3)
    field.aim(IDLE)
    expect(field.advance(0.02)).toBe(false)
  })

  it('keeps a faint trace of what was in use lately, fainter than any use now', () => {
    const field = new ExpertField(3)
    field.aim({ routed: [0, 0, 0], recent: [0, 5, 500] })
    field.settle()
    const [never, some, much] = [0, 1, 2].map((cell) => field.brightness(cell))
    expect(never).toBe(0)
    expect(some).toBeGreaterThan(never)
    expect(much).toBeGreaterThan(some)
    expect(much).toBeLessThanOrEqual(0.25)
  })

  describe('sparks', () => {
    /** Even numbers that are the same in every run. */
    function numbers() {
      let state = 1
      return () => (state = (state * 48271) % 2147483647) / 2147483647
    }
    /** How often cells that are all as busy light up in ten seconds, at 30
     *  frames a second. None of them is hot, as none stands out. */
    function sparksOf(cells: number, rate: number): number {
      const field = new ExpertField(cells)
      const random = numbers()
      field.aim({ routed: Array(cells).fill(rate), recent: Array(cells).fill(0) })
      let sparks = 0
      for (let frame = 0; frame < 300; frame++) {
        const before = Array.from({ length: cells }, (_, i) => field.brightness(i))
        field.advance(1 / 30, random)
        before.forEach((was, i) => (sparks += field.brightness(i) > was ? 1 : 0))
      }
      return sparks
    }

    it('come as often as lookups were counted', () => {
      const sparks = sparksOf(40, 0.5)
      expect(sparks).toBeGreaterThan(200 * 0.8)
      expect(sparks).toBeLessThan(200 * 1.2)
    })

    it('stay under 70 a second on the whole map, however busy it is', () => {
      const sparks = sparksOf(576, 33)
      expect(sparks).toBeGreaterThan(700 * 0.8)
      expect(sparks).toBeLessThan(700 * 1.2)
    })

    it('fade out of a cell that has no other heat', () => {
      const field = new ExpertField(2)
      field.aim({ routed: [5, 5], recent: [0, 0] })
      field.advance(0.03, () => 0)
      expect(field.brightness(0)).toBeCloseTo(0.9)
      field.advance(0.28, NONE)
      expect(field.brightness(0)).toBeCloseTo(0.33, 2)
    })
  })

  it('sends ripples out of hot cells alone, few at once, and each is gone in a second', () => {
    const field = new ExpertField(640)
    field.aim(SAMPLED)
    // Every cell that is looked up sparks, and every spark may start a ripple.
    field.advance(0.03, () => 0)
    const hot = heatOf(SAMPLED.routed)
    expect(field.ripples.length).toBeGreaterThan(0)
    expect(field.ripples.length).toBeLessThanOrEqual(10)
    expect(field.ripples.every(({ cell }) => hot[cell] > 0.6)).toBe(true)
    field.advance(0.9, NONE)
    expect(field.ripples).toHaveLength(0)
  })

  it('settles at what the sample says, without a spark', () => {
    const field = new ExpertField(3)
    field.aim(BUSY)
    field.advance(0.03, () => 0)
    field.settle()
    expect([0, 1, 2].map((cell) => field.brightness(cell))).toEqual([0, 0, 1])
    expect(field.ripples).toHaveLength(0)
  })
})

describe('what the map says', () => {
  const facts = (over: Partial<ExpertActivity>) =>
    Object.fromEntries(expertFacts(activity(over)).map(({ name, value }) => [name, value]))

  it('calls a sample one, and its lookups those of the experts shown', () => {
    const sample = { total: 10_240, cells: 'Sampled', ...SAMPLED } as const
    expect(facts(sample)).toEqual({
      'Experts shown': '640 of 10,240',
      'Each cell': '1 expert',
      'Their lookups': '59/s',
    })
    expect(expertSentence(sample)).toBe(
      'Expert activity now. 640 of 10,240 experts, 1 expert to a cell. ' +
        '47 of 640 cells in use, 59/s lookups, at most 2.9/s in one cell.',
    )
  })

  it('says how many experts a cell of sums has', () => {
    const sums = { total: 10_240, cells: 'Summed', ...SUMMED } as const
    expect(facts(sums)).toEqual({
      Experts: '10,240',
      'Each cell': '17 or 18 experts',
      Lookups: '19,200/s',
    })
    expect(expertSentence(sums)).toBe(
      'Expert activity now. 10,240 experts, 17 or 18 experts to a cell. ' +
        '576 of 576 cells in use, 19,200/s lookups, at most 371/s in one cell.',
    )
    expect(facts({ total: 1152, routed: Array(576).fill(1) })['Each cell']).toBe('2 experts')
  })

  it('calls a map with a cell for every expert neither', () => {
    for (const cells of ['Sampled', 'Summed'] as const) {
      expect(facts({ total: 3, cells, routed: [1, 0, 0.5], recent: [1, 0, 1] })).toEqual({
        Experts: '3',
        'Each cell': '1 expert',
        Lookups: '1.5/s',
      })
    }
  })

  it('says of an idle map that there are no lookups now', () => {
    expect(facts({}).Lookups).toBe('None now')
    expect(expertSentence(activity({}))).toBe(
      'Expert activity now. 4 experts, 2 experts to a cell. No lookups now.',
    )
  })
})
