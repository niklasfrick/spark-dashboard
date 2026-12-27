import { describe, expect, it } from 'vitest'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import {
  beyond,
  cutAt,
  honestLine,
  pileUp,
  roundingStep,
  settlingTime,
  sliceLength,
  splitAtGaps,
  undoRounding,
  type Vertex,
} from './line'

const T = 1_700_000_000_000

/** Readings half a second apart from `T`. A null is a sample that never came. */
const series = (values: (number | null)[], from = T): DataPoint[] =>
  values.flatMap((value, i) => (value === null ? [] : [{ timestamp: from + i * 500, value }]))

/** Integer noise with no pattern to it, the same on every run. */
const noise = (length: number) =>
  Array.from({ length }, (_, i) => Math.round(40 + 12 * Math.sin(i / 9) + ((i * 7919) % 13) - 6))

describe('undoing a source’s rounding', () => {
  it('crosses halfway between two runs one step apart', () => {
    expect(undoRounding([70, 70, 71, 71], 1)).toEqual([70, 70.25, 70.75, 71].map((v) => expect.closeTo(v)))
  })

  it('keeps a larger change the jump it is', () => {
    expect(undoRounding([40, 40, 40, 60, 60, 60], 1)).toEqual([40, 40, 40, 60, 60, 60])
  })

  it('never leaves a reading by more than half a step', () => {
    const readings = noise(1820)
    const values = undoRounding(readings, 1)
    expect(Math.max(...values.map((v, i) => Math.abs(v - readings[i])))).toBeLessThanOrEqual(0.5)
  })

  it('leaves a source that does not round alone', () => {
    expect(undoRounding([70, 71, 70], 0)).toEqual([70, 71, 70])
  })
})

describe('whether a source rounds', () => {
  it('is read off the unit and the readings', () => {
    expect(roundingStep('celsius', series([70, 71]))).toBe(1)
    expect(roundingStep('percent', series([12.4, 13]))).toBe(0)
  })

  it('is never so for a count, whose steps really happened', () => {
    expect(roundingStep('count', series([3, 4]))).toBe(0)
  })
})

describe('gaps', () => {
  it('split a line where samples are missing', () => {
    const data = series([1, 2, 3, ...Array(10).fill(null), 4, 5])
    expect(splitAtGaps(data).map((run) => run.map(({ value }) => value))).toEqual([
      [1, 2, 3],
      [4, 5],
    ])
  })

  it('are not a sample or two that came late', () => {
    expect(splitAtGaps(series([1, 2, null, null, 3, 4]))).toHaveLength(1)
  })

  it('are measured against the series’ own pace', () => {
    // An engine polled every five seconds.
    const slow = [0, 5, 10, 15, 20].map((s) => ({ timestamp: T + s * 1000, value: s }))
    expect(splitAtGaps(slow)).toHaveLength(1)
  })

  it('are none in a series of no readings, or one', () => {
    expect(splitAtGaps([])).toEqual([])
    expect(splitAtGaps(series([1]))).toHaveLength(1)
  })
})

describe('slices', () => {
  it('last at least two pixels, in whole samples', () => {
    expect(sliceLength(500 / 300_000)).toBe(1500)
    // A plot wide enough for every sample draws every sample.
    expect(sliceLength(1)).toBe(500)
  })

  it('stand for their readings by the mean, and keep the lowest and the highest', () => {
    const [run] = honestLine(series([10, 20, 30, 90, 10, 20, 30]), 0, 2000)
    expect(run[0]).toMatchObject({ value: 37.5, lo: 10, hi: 90 })
  })

  it('end the line at the newest reading', () => {
    const data = series([10, 20, 30, 90, 10, 20, 30])
    const [run] = honestLine(data, 0, 2000)
    expect(run.at(-1)).toMatchObject({ t: data.at(-1)!.timestamp, value: 30, lo: 10, hi: 30 })
  })

  it('do not change once they have closed', () => {
    const data = series(noise(1000))
    const earlier = honestLine(data.slice(0, 900), 0, 1500)[0].slice(0, -1)
    const later = honestLine(data, 0, 1500)[0]
    expect(later.slice(0, earlier.length)).toEqual(earlier)
  })

  it('start at the same times whatever the oldest reading is', () => {
    const data = series(noise(1000))
    const all = honestLine(data, 0, 1500)[0]
    const aged = honestLine(data.slice(50), 0, 1500)[0]
    // The first slice may have lost some of its readings; the rest are as they were.
    expect(aged.slice(1)).toEqual(all.slice(-(aged.length - 1)))
  })
})

describe('parts piled up', () => {
  it('each stand on the ones below', () => {
    const piled = pileUp([series([1, 2]), series([10, 20]), series([100, 200])])
    expect(piled.map((part) => part.map(({ value }) => value))).toEqual([
      [1, 2],
      [11, 22],
      [111, 222],
    ])
  })

  it('leave out a time one of them has no reading for', () => {
    const piled = pileUp([series([1, 2, 3]), series([10, null, 30])])
    expect(piled[1].map(({ timestamp, value }) => [timestamp - T, value])).toEqual([
      [0, 11],
      [1000, 33],
    ])
  })
})

describe('the stretches beyond a limit', () => {
  const run = (...values: number[]): Vertex[] =>
    values.map((value, i) => ({ t: i * 10, value, lo: value - 1, hi: value + 1 }))

  it('start and end where the highest readings cross it', () => {
    const [stretch, ...others] = beyond(run(68, 72, 68), 70)
    expect(others).toEqual([])
    expect(stretch).toEqual([
      { t: 2.5, value: 70 },
      { t: 10, value: 73 },
      { t: 17.5, value: 70 },
    ])
  })

  it('run to the end of the data when the line is still out', () => {
    expect(beyond(run(60, 80, 90), 70)[0].at(-1)).toEqual({ t: 20, value: 91 })
    expect(beyond(run(80, 60), 70)[0][0]).toEqual({ t: 0, value: 81 })
  })

  it('are none for a line that stays inside', () => {
    expect(beyond(run(10, 20, 30), 70)).toEqual([])
  })

  it('are cut where the running excursion began', () => {
    const stretches = beyond(run(80, 60, 80, 80), 70)
    const { before, after } = cutAt(stretches, 20)
    expect(before).toHaveLength(2)
    expect(after).toHaveLength(1)
    expect([after[0][0].t, after[0].at(-1)!.t]).toEqual([20, 30])
    // Nothing is lost between the two.
    expect(before[1].at(-1)).toEqual(after[0][0])
  })

  it('are all ended ones while no excursion is running', () => {
    const stretches = beyond(run(60, 80, 60), 70)
    expect(cutAt(stretches, null)).toEqual({ before: stretches, after: [] })
  })
})

describe('how long a line takes to settle', () => {
  it.each([
    ['two pixels are three seconds', 2 / 3000, 500],
    ['two pixels are one second', 2 / 1000, 500],
    ['each reading has a slice of its own', 2 / 400, 500],
    ['a slice has one reading or two', 2 / 1500, 1000],
    ['a slice has two readings or three', 2 / 2500, 1000],
  ])('never changes a line older than that, where %s', (_, pxPerMs, interval) => {
    const readings = noise(200).map((value, i) => ({ timestamp: T + i * interval, value: value + 0.5 }))
    const length = sliceLength(pxPerMs)
    const pathUntil = (count: number, end: number) => {
      const [run] = honestLine(readings.slice(0, count), 0, length)
      // Up to the first point past the end, which the line in view leads to.
      return run.slice(0, run.findIndex(({ t }) => t >= end) + 1)
    }
    for (let count = 40; count < 199; count++) {
      const drawn = readings.slice(0, count)
      // The axis is one interval behind the newest reading, until the next.
      const end = drawn[count - 1].timestamp - settlingTime(pxPerMs, drawn)
      const seen = pathUntil(count, end)
      expect(seen.length).toBeGreaterThan(5)
      expect(pathUntil(199, end)).toEqual(seen)
    }
  })

  it('is the same however the readings are a millisecond early or late', () => {
    const every = (interval: number) => noise(50).map((value, i) => ({ timestamp: T + i * interval, value }))
    for (const pxPerMs of [2 / 900, 2 / 1500, 2 / 2000]) {
      const [least, most] = [999, 1001].map((interval) => settlingTime(pxPerMs, every(interval)))
      expect(Math.abs(least - most)).toBeLessThan(10)
    }
  })
})
