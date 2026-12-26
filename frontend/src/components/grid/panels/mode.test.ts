import { describe, expect, it } from 'vitest'
import { PANEL_DESCRIPTIONS, type DescribedPanelType } from '@/lib/dashboard/descriptions'
import type { PanelForm } from '@/lib/dashboard/forms'
import type { SeriesReading } from '@/lib/dashboard/readings'
import {
  bodyBox,
  cellGrid,
  coreGridLayout,
  drawnForm,
  engineTileScale,
  enginePanelMode,
  gaugeSizePx,
  hardwarePanelMode,
  levelGrid,
  panelDensity,
} from './mode'

describe('hardwarePanelMode', () => {
  it('renders the richest layout while the box is unmeasured', () => {
    // jsdom, and the first frame before ResizeObserver fires, both report 0.
    expect(hardwarePanelMode({ width: 0, height: 0 })).toBe('full')
  })

  it('drops to the compact value when the box is too short for a chart', () => {
    // A 1×1 cell on a laptop: ~100px wide, ~55px of content height.
    expect(hardwarePanelMode({ width: 100, height: 55 })).toBe('compact')
  })

  it('drops the gauge column when the box is tall but narrow', () => {
    expect(hardwarePanelMode({ width: 120, height: 300 })).toBe('chart')
  })

  it('shows gauge and chart when there is room for both', () => {
    // A 3×2 preset cell on a desktop viewport.
    expect(hardwarePanelMode({ width: 300, height: 140 })).toBe('full')
  })

  it('prefers compact over chart-only when the box is both short and narrow', () => {
    expect(hardwarePanelMode({ width: 100, height: 40 })).toBe('compact')
  })
})

describe('enginePanelMode', () => {
  it('renders the richest layout while the box is unmeasured', () => {
    expect(enginePanelMode({ width: 0, height: 0 })).toBe('full')
  })

  it('keeps the values and drops the chart in a short box', () => {
    // Two rows of engine tiles alone need most of this height.
    expect(enginePanelMode({ width: 400, height: 150 })).toBe('tiles')
  })

  it('charts under the values when the box is tall enough for both', () => {
    // A 4×3 preset cell on a desktop viewport.
    expect(enginePanelMode({ width: 400, height: 260 })).toBe('full')
  })

  it('keeps the chart in a narrow box, unlike the hardware panels', () => {
    // Engine panels have no gauge column competing for the width, so narrow is
    // not a reason to drop anything.
    expect(enginePanelMode({ width: 120, height: 300 })).toBe('full')
  })
})

describe('engineTileScale', () => {
  it('renders at the reference size while the box is unmeasured', () => {
    expect(engineTileScale({ width: 0, height: 0 }, 2, 'tiles')).toBe(13)
  })

  it('grows the numbers to fill a panel given half the page', () => {
    // The complaint this exists for: a 4×4 cell used to render 1080p-sized
    // numbers with the rest of the box empty under them.
    const big = engineTileScale({ width: 620, height: 430 }, 2, 'tiles')
    const small = engineTileScale({ width: 310, height: 200 }, 2, 'tiles')
    expect(big).toBeGreaterThan(small)
    expect(big).toBe(18)
  })

  it('shrinks them rather than letting a short box cut them off', () => {
    // A 2×1 cell: two rows of tiles have ~70px between them.
    const scale = engineTileScale({ width: 310, height: 85 }, 2, 'tiles')
    expect(scale).toBeLessThan(13)
    // Two rows at 3.2em of the base still fit the box they were sized against.
    expect(2 * 3.2 * scale).toBeLessThanOrEqual(85)
  })

  it('stops shrinking at the size numbers stop being readable', () => {
    // Past this the box is clipped instead: an unreadable tile is not a tile.
    expect(engineTileScale({ width: 310, height: 20 }, 3, 'tiles')).toBe(10)
  })

  it('gives more rows a smaller base than fewer in the same box', () => {
    // Six latency tiles and four cache ones cannot be the same size in the
    // same cell: the row count is what the height is divided by.
    const box = { width: 600, height: 160 }
    expect(engineTileScale(box, 3, 'tiles')).toBeLessThan(engineTileScale(box, 2, 'tiles'))
  })

  it('sizes off the width when the box is a tall sliver', () => {
    // Height alone would say the maximum; numbers that big would not fit across
    // a panel one column wide.
    expect(engineTileScale({ width: 288, height: 600 }, 2, 'tiles')).toBe(14.4 /* 288 / 20 */)
  })

  it('leaves the chart its room when the panel has one', () => {
    const box = { width: 900, height: 250 }
    expect(engineTileScale(box, 3, 'full')).toBeLessThan(engineTileScale(box, 3, 'tiles'))
  })
})

describe('coreGridLayout', () => {
  it('renders the richest layout while the box is unmeasured', () => {
    // jsdom reports 0×0, and so does the first frame before ResizeObserver
    // fires — the same fallback the panel modes take.
    expect(coreGridLayout({ width: 0, height: 0 }, 8)).toEqual({ columns: 4, labelled: true })
  })

  it('tiles a wide box in more columns than a square one', () => {
    // Square cells are the goal: a row of slivers says nothing about which
    // cores are busy.
    expect(coreGridLayout({ width: 400, height: 100 }, 8).columns).toBe(6)
    expect(coreGridLayout({ width: 200, height: 200 }, 8).columns).toBe(3)
  })

  it('never asks for more columns than there are cores', () => {
    expect(coreGridLayout({ width: 400, height: 100 }, 2).columns).toBe(2)
  })

  it('labels the cells once they are big enough to read', () => {
    // A 6×3 panel on a desktop viewport, on a 16-core host.
    expect(coreGridLayout({ width: 480, height: 200 }, 16).labelled).toBe(true)
  })

  it('drops the labels when the cells come out as texture', () => {
    // 96 cores in a 1×1 cell: a block of colour is all that fits, and it is
    // still worth showing — the load is legible as a pattern.
    const layout = coreGridLayout({ width: 100, height: 55 }, 96)
    expect(layout.labelled).toBe(false)
    expect(layout.columns).toBeGreaterThan(1)
  })

  it('survives a host that reports no cores at all', () => {
    expect(coreGridLayout({ width: 400, height: 100 }, 0)).toEqual({ columns: 1, labelled: true })
  })
})

describe('gaugeSizePx', () => {
  it('caps at the size the pre-grid dashboard used', () => {
    expect(gaugeSizePx(400)).toBe(96)
  })

  it('fills the row height when the box is smaller than the cap', () => {
    expect(gaugeSizePx(80)).toBe(72)
  })

  it('never shrinks below legibility, and treats unmeasured as the cap', () => {
    expect(gaugeSizePx(30)).toBe(40)
    expect(gaugeSizePx(0)).toBe(96)
  })
})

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
    history: id,
    charted: true,
    detail: null,
    headline: false,
    part: false,
    slot: 0,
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
        charted: 'source' in series ? 'history' in series.source || 'latency' in series.source : true,
        headline: series.headline ?? false,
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
  return drawnForm(chosen, PANEL_DESCRIPTIONS[type], readings(type, only), { width, height })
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
    ['disk-io', 'line', 300, 120, 'line'],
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
    })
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
    })
  })

  it('draws the values where a trend is left no history and a gauge no scale', () => {
    expect(drawn('engine-cache', 'line', 600, 400, ['prefix-queries'])).toMatchObject({
      form: 'figure',
      insteadOf: 'line',
    })
    expect(drawn('memory', 'gauge', 600, 400, ['gpu', 'cpu'])).toMatchObject({
      form: 'table',
      insteadOf: 'gauge',
    })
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

describe('bodyBox', () => {
  it('leaves what the frame and its header do not take', () => {
    expect(bodyBox({ width: 300, height: 240 }, 'one')).toEqual({ width: 276, height: 174 })
    // The value goes below the title in a narrow panel.
    expect(bodyBox({ width: 150, height: 110 }, 'one')).toEqual({ width: 130, height: 41 })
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

describe('levelGrid', () => {
  it('stacks levels in one column while the height holds them', () => {
    expect(levelGrid(5, { width: 600, height: 120 })).toEqual({ columns: 1, rows: 5, narrow: false })
    expect(levelGrid(5, { width: 600, height: 70 })).toEqual({ columns: 2, rows: 3, narrow: false })
  })

  it('puts the scale under the name in a narrow box', () => {
    expect(levelGrid(2, { width: 130, height: 90 })).toEqual({ columns: 1, rows: 2, narrow: true })
  })

  it('has none where neither way holds them', () => {
    expect(levelGrid(5, { width: 300, height: 60 })).toBeNull()
  })
})
