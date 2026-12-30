import { describe, expect, it } from 'vitest'
import { PANEL_DESCRIPTIONS, type DescribedPanelType } from '@/lib/dashboard/descriptions'
import { hasHistory, type PanelForm } from '@/lib/dashboard/forms'
import { defaultPanelTitle } from '@/lib/dashboard/panels'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { makeReading } from '@/test/readings'
import { bodyBox, cellGrid, drawnForm, eachWidths, headerFigure, levelsLayout, panelDensity } from './mode'

describe('panelDensity', () => {
  it.each([
    [150, 110, 'small'],
    // Wide and flat is still small: there is no height for a subtitle.
    [600, 149, 'small'],
    [199, 400, 'small'],
    [200, 150, 'medium'],
    [399, 400, 'medium'],
    [400, 240, 'wide'],
    [900, 339, 'wide'],
    [560, 340, 'large'],
    // Unmeasured keeps everything a panel can say.
    [0, 0, 'medium'],
  ] as const)('%i x %i is %s', (width, height, density) => {
    expect(panelDensity({ width, height })).toBe(density)
  })
})

/** The readings of a panel type on a target that reports everything. */
function readings(type: DescribedPanelType, only?: string[]): SeriesReading[] {
  const description = PANEL_DESCRIPTIONS[type]
  const reading = (id: string, over: Partial<SeriesReading>): SeriesReading => ({
    id,
    label: id,
    unit: 'percent',
    now: { state: 'value', value: 50 },
    max: null,
    limits: null,
    targets: [],
    history: id,
    charted: true,
    detail: null,
    awaited: false,
    quiet: false,
    headline: false,
    part: false,
    color: 1,
    ...over,
  })
  if (type === 'cpu-cores') {
    return Array.from({ length: 20 }, (_, i) => reading(`core:${i}`, { max: 100 }))
  }
  return description.series
    .filter(({ id }) => !only || only.includes(id))
    .map((series) =>
      reading(series.id, {
        unit: series.unit,
        max: series.max === undefined ? null : 100,
        limits: series.limits === undefined ? null : { warning: 80, critical: 95 },
        charted: hasHistory(series),
        headline: series.id === description.parts?.of,
        part: description.parts?.series.includes(series.id) ?? false,
      }),
    )
}

function drawn(
  type: DescribedPanelType,
  chosen: PanelForm | undefined,
  width: number,
  height: number,
  only?: string[],
) {
  return drawnForm(
    defaultPanelTitle(type),
    chosen,
    PANEL_DESCRIPTIONS[type],
    readings(type, only),
    { width, height },
  )
}

/** A 1 x 1 cell on a phone-sized laptop, where next to nothing fits. */
const TINY = [100, 55] as const

describe('drawnForm', () => {
  it('draws the recommended form until the operator picks one', () => {
    expect(drawn('gpu-power', undefined, 300, 240)).toMatchObject({
      form: 'gauge',
      insteadOf: null,
    })
    expect(drawn('gpu-power', 'columns', 300, 240)).toMatchObject({
      form: 'columns',
      insteadOf: null,
    })
  })

  it('draws every form as chosen in an unmeasured box', () => {
    for (const form of ['line', 'gauge', 'level', 'stacked', 'table', 'figure'] as const) {
      expect(drawn('memory', form, 0, 0), form).toMatchObject({ form, insteadOf: null })
    }
  })

  // What each form gives way to, in the first box too small for it.
  it.each([
    // One value.
    ['gpu-power', 'gauge', 150, 110, 'gauge'],
    ['gpu-power', 'gauge', 100, 90, 'figure'],
    ['gpu-power', 'gauge', 300, 72, 'level'],
    ['gpu-power', 'level', 150, 110, 'level'],
    ['gpu-power', 'level', ...TINY, 'figure'],
    ['gpu-power', 'line', 150, 110, 'line'],
    ['gpu-power', 'line', ...TINY, 'figure'],
    ['gpu-power', 'columns', ...TINY, 'figure'],
    ['gpu-power', 'figure', ...TINY, 'figure'],
    // Two in one plot, which goes for their names and values when it is narrow.
    ['disk-io', 'line', 340, 120, 'line'],
    ['disk-io', 'line', 300, 120, 'table'],
    ['disk-io', 'line', 190, 300, 'table'],
    // A stack is one value in its header, so it holds as a line does.
    ['memory', 'stacked', 150, 110, 'stacked'],
    ['memory', 'stacked', ...TINY, 'table'],
    // Six in rows, each at least 28 px high.
    ['engine-latency', 'line', 400, 300, 'line'],
    ['engine-latency', 'line', 400, 200, 'table'],
    ['engine-latency', 'line', 190, 600, 'table'],
    // Several gauges, levels and figures.
    ['engine-slo-goodput', 'gauge', 600, 200, 'gauge'],
    ['engine-slo-goodput', 'gauge', 280, 190, 'level'],
    ['engine-slo-goodput', 'level', 300, 190, 'level'],
    ['engine-slo-goodput', 'level', 300, 110, 'table'],
    ['engine-slo-goodput', 'figure', 300, 240, 'figure'],
    // Two columns of these rates would run into each other.
    ['engine-decode-throughput', 'figure', 310, 180, 'figure'],
    ['engine-decode-throughput', 'figure', 230, 180, 'table'],
    ['engine-slo-goodput', 'figure', 150, 110, 'table'],
    // One per core.
    ['cpu-cores', 'heatmap', 300, 240, 'heatmap'],
    ['cpu-cores', 'heatmap', 300, 110, 'cells'],
    ['cpu-cores', 'heatmap', 190, 400, 'cells'],
    ['cpu-cores', 'level', 600, 380, 'level'],
    ['cpu-cores', 'level', 300, 240, 'cells'],
    ['cpu-cores', 'cells', ...TINY, 'cells'],
    ['cpu-cores', 'table', ...TINY, 'table'],
  ] as const)('%s as %s in %i x %i draws a %s', (type, chosen, width, height, form) => {
    expect(drawn(type, chosen, width, height)).toMatchObject({
      form,
      insteadOf: form === chosen ? null : chosen,
      lacks: form === chosen ? null : 'room',
    })
  })

  // jsdom takes letters for wider than they are. The sizes of a real page are in
  // steadyPanels.browser.test.tsx.
  it.each([
    [undefined, 420, 270, 'area', 'each'],
    [undefined, 260, 270, 'area', 'rows'],
    ['line', 260, 270, 'line', 'rows'],
    // The totals go first, and then a plot too low for its scale.
    [undefined, 260, 200, 'area', 'rows'],
    [undefined, 260, 180, 'table', 'none'],
    ['line', 260, 180, 'table', 'none'],
    // No row holds the longest rate.
    [undefined, 210, 270, 'table', 'none'],
  ] as const)('puts the values of three lines in rows before it drops the plot: %s in %i x %i', (chosen, width, height, form, figures) => {
    expect(drawn('engine-decode-throughput', chosen, width, height)).toMatchObject({ form, figures })
  })

  // What the settings tell the operator to do about it.
  it.each([
    ['disk-io', 'columns', 206, 110, 2],
    ['engine-latency', 'line', 400, 200, 6],
    ['engine-slo-goodput', 'gauge', 280, 190, 5],
    // One value, or one that would not fit either, or a stack, which one is not.
    ['gpu-power', 'gauge', 100, 90, null],
    ['disk-io', 'columns', ...TINY, null],
    ['disk-io', 'stacked', 190, 300, null],
    // Nobody picks one core.
    ['cpu-cores', 'level', 300, 240, null],
  ] as const)('counts the series of %s as %s in %i x %i, if one would fit: %s', (type, chosen, width, height, crowd) => {
    expect(drawn(type, chosen, width, height)).toMatchObject({ lacks: 'room', crowd })
  })

  it('gives way by the same rules under automatic, and says nothing of it', () => {
    expect(drawn('gpu-power', undefined, ...TINY)).toMatchObject({
      form: 'figure',
      insteadOf: null,
    })
  })

  it('draws an area where a stack is left one part, in a box of any size', () => {
    expect(drawn('memory', 'stacked', 600, 400, ['used', 'cache'])).toMatchObject({
      form: 'area',
      insteadOf: 'stacked',
      lacks: 'data',
    })
  })

  it('draws the values where a trend is left no history and a gauge no scale', () => {
    expect(drawn('engine-cache', 'line', 600, 400, ['prefix-queries'])).toMatchObject({
      form: 'figure',
      insteadOf: 'line',
      lacks: 'data',
    })
    expect(drawn('memory', 'gauge', 600, 400, ['gpu', 'cpu'])).toMatchObject({
      form: 'table',
      insteadOf: 'gauge',
      lacks: 'data',
    })
  })
})

describe('the totals under a form', () => {
  const totals = (type: DescribedPanelType, form: PanelForm, width: number, height: number) =>
    drawn(type, form, width, height).counts.map(({ id }) => id)

  it('has the ones a trend and a gauge cannot draw', () => {
    expect(totals('engine-cache', 'line', 320, 260)).toEqual(['prefix-queries'])
    expect(totals('engine-spec-decode', 'gauge', 320, 360)).toEqual(['accepted', 'drafted'])
  })

  it('has none where the form has every value', () => {
    expect(totals('engine-cache', 'table', 320, 260)).toEqual([])
    expect(totals('engine-cache', 'figure', 320, 260)).toEqual([])
  })

  it('goes before the form does, in a low panel', () => {
    expect(drawn('engine-cache', 'line', 320, 180)).toMatchObject({ form: 'line', counts: [] })
  })

  it('shows swap and memory pressure in the low panel of the default page, on a laptop too', () => {
    expect(totals('memory', 'stacked', 311, 180)).toEqual(['swap', 'pressure'])
    expect(totals('memory', 'stacked', 311, 160)).toEqual(['swap', 'pressure'])
  })

  it('leaves them out where the plot would have no height left, and in a small panel', () => {
    expect(drawn('memory', 'stacked', 205, 152)).toMatchObject({ form: 'stacked', counts: [] })
    expect(totals('memory', 'stacked', 311, 149)).toEqual([])
  })
})

describe('what the header holds', () => {
  it.each([
    ['gpu-utilization', 'line', 300, 240, 'one'],
    ['gpu-utilization', 'gauge', 300, 240, 'none'],
    ['gpu-utilization', 'figure', 300, 240, 'none'],
    // The value sits over the scale, and beside the title where that is flat.
    ['gpu-utilization', 'level', 300, 240, 'none'],
    ['gpu-utilization', 'level', 300, 110, 'one'],
    ['gpu-utilization', 'level', 150, 110, 'none'],
    ['disk-io', 'line', 300, 240, 'each'],
    ['disk-io', 'stacked', 300, 240, 'each'],
    ['memory', 'stacked', 300, 240, 'one'],
    // Rows name their own values.
    ['engine-latency', 'line', 400, 300, 'none'],
    ['cpu-cores', 'heatmap', 300, 240, 'one'],
    ['cpu-cores', 'cells', 300, 240, 'one'],
    ['engine-latency', 'table', 400, 300, 'none'],
  ] as const)('of %s as %s in %i x %i: %s', (type, chosen, width, height, figures) => {
    expect(drawn(type, chosen, width, height).figures).toBe(figures)
  })
})

describe('headerFigure', () => {
  const load = makeReading({ unit: 'percent', max: 100 })
  const place = (title: string, width: number, height: number) =>
    headerFigure(title, load, { width, height })

  it('is the density’s own size beside a title that leaves room for it', () => {
    expect(place('Load', 620, 400)).toEqual({ px: 64, under: false })
    expect(place('Load', 300, 240)).toEqual({ px: 36, under: false })
    expect(place('Load', 0, 0)).toEqual({ px: 36, under: false })
  })

  it('steps down before it cuts the title, and goes below it at last', () => {
    expect(place('GPU utilization', 240, 240)).toEqual({ px: 28, under: false })
    expect(place('GPU utilization', 205, 180)).toEqual({ px: 36, under: true })
    // A low panel has less height to give.
    expect(place('GPU utilization', 205, 90)).toEqual({ px: 24, under: false })
    expect(place('Speculative decoding', 205, 90)).toEqual({ px: 20, under: true })
  })

  it('is below the title in every narrow panel', () => {
    expect(place('Load', 150, 110)).toEqual({ px: 28, under: true })
  })

  it('leaves room for the plate and the icon of a state', () => {
    const judged = { ...load, limits: { warning: 80, critical: 95 } }
    const box = { width: 205, height: 90 }
    expect(headerFigure('GPU utilization', load, box).under).toBe(false)
    expect(headerFigure('GPU utilization', judged, box).under).toBe(true)
  })

  it('leaves the words of a limit and what the value is out of whole', () => {
    const box = { width: 205, height: 180 }
    expect(headerFigure('GPU', load, box).under).toBe(false)
    const watts = { ...load, unit: 'watts' as const, max: 600, limits: { warning: 480, critical: 570 } }
    expect(headerFigure('GPU', watts, box).under).toBe(true)
    expect(headerFigure('GPU', { ...load, detail: '95.6 GB / 95.6 GB' }, box).under).toBe(true)
  })

  it('leaves the controls of the panel their room', () => {
    const box = { width: 300, height: 240 }
    expect(headerFigure('Latency', load, box, 0).under).toBe(false)
    expect(headerFigure('Latency', load, box, 140).under).toBe(true)
    // A small panel has none.
    expect(headerFigure('Latency', load, { width: 300, height: 110 }, 140).under).toBe(false)
  })

  it('shrinks into a narrow panel, and at last leaves out a unit that cannot change', () => {
    const at = (unit: SeriesReading['unit']) =>
      headerFigure('Load', makeReading({ unit, max: null }), { width: 100, height: 180 })
    expect(at('mhz').px).toBeLessThan(28)
    expect(at('mhz').unitless).toBeUndefined()
    expect(at('tokens-per-sec').unitless).toBe(true)
    // 999.9 of what it does not say would be wrong by a thousand.
    expect(at('bytes-per-sec').unitless).toBeUndefined()
  })
})

describe('bodyBox', () => {
  it('leaves what the frame and its header do not take', () => {
    const beside = { px: 36, under: false }
    expect(bodyBox({ width: 300, height: 240 }, 'one', beside)).toEqual({ width: 276, height: 174 })
    expect(bodyBox({ width: 150, height: 110 }, 'one', { px: 28, under: true })).toEqual({
      width: 130,
      height: 41,
    })
    expect(bodyBox({ width: 150, height: 110 }, 'none')).toEqual({ width: 130, height: 71 })
  })

  it('is unmeasured with the panel', () => {
    expect(bodyBox({ width: 0, height: 0 }, 'one')).toEqual({ width: 0, height: 0 })
  })
})

describe('cellGrid', () => {
  const min = { width: 100, height: 50 }

  it('gives each cell the most room at the shape asked for', () => {
    expect(cellGrid(4, { width: 400, height: 200 }, min)).toEqual({ columns: 2, rows: 2 })
    expect(cellGrid(4, { width: 800, height: 60 }, min)).toEqual({ columns: 4, rows: 1 })
    expect(cellGrid(4, { width: 110, height: 400 }, min)).toEqual({ columns: 1, rows: 4 })
  })

  it('has none where a cell would fall below its least', () => {
    expect(cellGrid(4, { width: 199, height: 99 }, min)).toBeNull()
  })
})

describe('levelsLayout', () => {
  const goodput = (count: number, now: SeriesReading['now'] = { state: 'value', value: 50 }) =>
    Array.from({ length: count }, (_, i) =>
      makeReading({ id: `${i}`, label: 'TTFT ≤ 500 ms', unit: 'percent-tenths', max: 100, now }),
    )
  const layout = (count: number, width: number, height: number, now?: SeriesReading['now']) => {
    const size = { width, height }
    return levelsLayout(goodput(count, now), size, size)
  }

  it('stacks levels in one column while the height holds them', () => {
    expect(layout(5, 600, 120)).toMatchObject({ columns: 1, rows: 5, narrow: false })
    expect(layout(5, 600, 70)).toMatchObject({ columns: 2, rows: 3, narrow: false })
  })

  it('puts the scale under the name in a narrow box, with air to the next level', () => {
    expect(layout(4, 182, 209)).toMatchObject({ columns: 1, rows: 4, narrow: true })
    expect(layout(5, 182, 209)).toBeNull()
  })

  it('puts a short scale under its name where there is height for it', () => {
    const two = ['TAR', 'TAR live'].map((label) => makeReading({ id: label, label, max: 100 }))
    const at = (height: number) => levelsLayout(two, { width: 215, height }, { width: 239, height })
    expect(at(130)).toMatchObject({ rows: 2, narrow: true, scale: 215 })
    expect(at(60)).toMatchObject({ rows: 2, narrow: false })
  })

  it('has none where a word would be cut', () => {
    expect(layout(5, 300, 60)).toBeNull()
    expect(layout(2, 130, 90)).toBeNull()
  })

  it('gives the words of a level that is not reported the room of its scale', () => {
    const [first, ...others] = goodput(5)
    const box = { width: 288, height: 300 }
    const some = [first, ...others.map((one) => ({ ...one, now: { state: 'not-reported' } as const }))]
    expect(levelsLayout(some, box, box)?.scale).toBe(levelsLayout([first], box, box)?.scale)
  })
})

describe('several figures in a header', () => {
  const series = ['Live', 'Avg', 'Per request'].map((label) =>
    makeReading({ id: label, label, unit: 'tokens-per-sec', max: null }),
  )

  it('each keep the room of their name, however short the value under it', () => {
    const widths = eachWidths(series, 6)
    expect(widths[2]).toBeGreaterThan(widths[0])
  })

  it('each keep one room, with a value, a longer one or none yet', () => {
    const at = (now: SeriesReading['now']) =>
      eachWidths(series.map((one) => ({ ...one, now })), 10)
    const usual = at({ state: 'value', value: 9.9 })
    expect(at({ state: 'value', value: 98_520 })).toEqual(usual)
    expect(at({ state: 'pending' })).toEqual(usual)
  })
})
