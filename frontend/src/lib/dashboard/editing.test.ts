import { describe, expect, it } from 'vitest'
import { FOLLOW, UNREADABLE } from './bindings'
import { chosenColor, colorLevel, presetSlot, sameColors } from './colors'
import {
  addPanel,
  applyLayoutChanges,
  judgeDrop,
  refusedPanelTitle,
  removePanel,
  renamePanel,
  repointPanel,
  requestedCells,
  resetSeriesColor,
  restorePanel,
  sessionIsDirty,
  setPanelColor,
  setPanelForm,
  setPanelSeries,
  setPanelTotals,
  setPanelWindow,
  spreadPanelColor,
  withPagePanels,
  type ColoredPage,
} from './editing'
import { offeredForms, selectableSeries, shownSeries } from './forms'
import { defaultPanelSize, PANEL_TYPE_IDS } from './panels'
import { GRID_COLUMNS, GRID_MAX_ROWS, type PanelGeometry } from './grid'
import {
  DASHBOARD_SCHEMA_VERSION,
  DEFAULT_TIME_WINDOW,
  parseDashboardDocument,
  writePanel,
  type DashboardDocument,
  type DashboardPanel,
} from './schema'

function panel(id: string, geometry: PanelGeometry): DashboardPanel {
  return { id, type: 'memory', geometry, binding: FOLLOW, window: DEFAULT_TIME_WINDOW }
}

const at = (x: number, y: number, w: number, h: number): PanelGeometry => ({ x, y, w, h })

describe('applying a layout change', () => {
  it('moves the panel the change names and leaves the others alone', () => {
    const panels = [panel('a', at(0, 0, 6, 4)), panel('b', at(6, 0, 6, 4))]

    const moved = applyLayoutChanges(panels, [{ id: 'b', geometry: at(0, 4, 6, 4) }])

    expect(moved.map((p) => [p.id, p.geometry])).toEqual([
      ['a', at(0, 0, 6, 4)],
      ['b', at(0, 4, 6, 4)],
    ])
  })

  it('keeps everything the panel is besides its geometry', () => {
    const titled = { ...panel('a', at(0, 0, 6, 4)), title: 'RAM, big', window: '15m' as const }

    const [moved] = applyLayoutChanges([titled], [{ id: 'a', geometry: at(2, 2, 4, 2) }])

    expect(moved).toEqual({ ...titled, geometry: at(2, 2, 4, 2) })
  })

  it('reads a sparse geometry the way the grid library writes one', () => {
    // The library omits values equal to its defaults, so a 1×1 panel arrives
    // with neither width nor height. Normalizing here is what keeps the
    // document dense enough for a later migration to read without guessing.
    const [moved] = applyLayoutChanges(
      [panel('a', at(0, 0, 6, 4))],
      [{ id: 'a', geometry: { x: 3, y: 2 } as PanelGeometry }],
    )

    expect(moved.geometry).toEqual(at(3, 2, 1, 1))
  })

  it('ignores a change naming a panel this page does not have', () => {
    const panels = [panel('a', at(0, 0, 6, 4))]

    expect(applyLayoutChanges(panels, [{ id: 'ghost', geometry: at(0, 4, 6, 4) }])).toBe(panels)
  })

  it('hands back the very same list when nothing actually moved', () => {
    // Identity is the signal a caller uses to leave its state untouched, so a
    // change event that repeats the current geometry costs no re-render.
    const panels = [panel('a', at(0, 0, 6, 4))]

    expect(applyLayoutChanges(panels, [{ id: 'a', geometry: at(0, 0, 6, 4) }])).toBe(panels)
    expect(applyLayoutChanges(panels, [])).toBe(panels)
  })
})

describe('putting a page’s panels back into the document', () => {
  const document = (): DashboardDocument => ({
    version: 1,
    pages: [
      { id: 'one', name: 'One', panels: [panel('a', at(0, 0, 6, 4))] },
      { id: 'two', name: 'Two', panels: [panel('b', at(0, 0, 6, 4))] },
    ],
  })

  it('replaces only the named page’s panels', () => {
    const next = withPagePanels(document(), 'two', [panel('b', at(6, 0, 6, 4))], undefined)

    expect(next.pages[0]).toEqual(document().pages[0])
    expect(next.pages[1].panels[0].geometry).toEqual(at(6, 0, 6, 4))
    expect(next.pages[1].name).toBe('Two')
  })

  it('leaves a document with no such page exactly as it was', () => {
    const before = document()

    expect(withPagePanels(before, 'gone', [], undefined)).toEqual(document())
  })

  it('stores the phone order with them, without the panels that are gone', () => {
    const panels = [panel('b', at(0, 0, 6, 4)), panel('c', at(6, 0, 6, 4))]
    const ordered = withPagePanels(document(), 'two', panels, ['c', 'gone', 'b'])

    expect(ordered.pages[1].phoneOrder).toEqual(['c', 'b'])
    expect(ordered.pages[0]).toEqual(document().pages[0])
    expect(withPagePanels(ordered, 'two', panels, undefined).pages[1].phoneOrder).toBeUndefined()
  })
})

describe('what a finished drag or resize was asking for', () => {
  const cell = { width: 50, height: 30 }
  const from = at(3, 2, 4, 2)

  it('moves the panel by the cells the pointer crossed', () => {
    expect(requestedCells('move', from, { dx: 2 * 50, dy: 3 * 30 }, cell)).toEqual(at(5, 5, 4, 2))
  })

  it('grows the panel by the cells the pointer crossed', () => {
    expect(requestedCells('resize', from, { dx: 1 * 50, dy: 2 * 30 }, cell)).toEqual(at(3, 2, 5, 4))
  })

  it('rounds to the nearest cell, the way a dropped panel snaps', () => {
    expect(requestedCells('move', from, { dx: 2 * 50 + 12, dy: 3 * 30 - 11 }, cell)).toEqual(
      at(5, 5, 4, 2),
    )
    expect(requestedCells('move', from, { dx: 14, dy: -9 }, cell)).toEqual(from)
  })

  it('keeps a request that runs past the bottom of the grid, because that is the interesting one', () => {
    // Clamping here would hide exactly what the row cap exists to surface.
    const moved = requestedCells('move', from, { dx: 0, dy: 5 * 30 }, cell)!
    const grown = requestedCells('resize', from, { dx: 0, dy: 5 * 30 }, cell)!

    expect(moved.y + moved.h).toBeGreaterThan(GRID_MAX_ROWS)
    expect(grown.y + grown.h).toBeGreaterThan(GRID_MAX_ROWS)
  })

  it('never asks for a negative cell or an empty panel', () => {
    expect(requestedCells('move', from, { dx: -20 * 50, dy: -20 * 30 }, cell)).toEqual(
      at(0, 0, 4, 2),
    )
    expect(requestedCells('resize', from, { dx: -20 * 50, dy: -20 * 30 }, cell)).toEqual(
      at(3, 2, 1, 1),
    )
  })

  it('knows nothing when the grid has not been measured', () => {
    // jsdom measures every box as 0×0, and so does the first frame before
    // layout. Guessing there would accuse the grid of refusing a drop that
    // never happened.
    expect(requestedCells('move', from, { dx: 0, dy: 0 }, { width: 0, height: 0 })).toBeNull()
  })
})

describe('judging what the grid did with a drop', () => {
  const from = at(0, 4, 6, 4)

  it('is granted when the panel landed where it was asked to', () => {
    expect(judgeDrop(from, at(3, 2, 6, 4), at(3, 2, 6, 4))).toBe('granted')
  })

  it('is out of room when the panel was asked to move and did not', () => {
    expect(judgeDrop(from, at(0, 6, 6, 4), from)).toBe('out-of-room')
  })

  it('is out of room when a resize was refused outright', () => {
    expect(judgeDrop(from, at(0, 4, 6, 6), from)).toBe('out-of-room')
  })

  it('is granted when the engine reflowed the page around the drop', () => {
    // Landing on a neighbour makes the engine swap or push it, so the cells the
    // panel ends on are routinely not the ones it was dropped on. Calling that
    // a full page would put a refusal in front of nearly every successful drag.
    expect(judgeDrop(from, at(0, 0, 6, 4), at(0, 1, 6, 4))).toBe('granted')
  })

  it('is granted when the operator put the panel back where it came from', () => {
    expect(judgeDrop(from, from, from)).toBe('granted')
  })

  it('does not call the grid’s own edges a refusal', () => {
    // Dragging past the left or right edge is the operator meeting the frame,
    // not the page being full: the grid keeps the panel inside its columns and
    // that is the placement they got.
    const wide = at(GRID_COLUMNS - 4, 0, 4, 2)
    expect(judgeDrop(wide, at(GRID_COLUMNS, 0, 4, 2), wide)).toBe('granted')

    const full = at(0, 0, GRID_COLUMNS, 2)
    expect(judgeDrop(full, at(0, 0, GRID_COLUMNS + 3, 2), full)).toBe('granted')
  })

  it('says nothing when there was no measurable request', () => {
    expect(judgeDrop(from, null, from)).toBe('granted')
  })
})

describe('naming the panel a refusal is about', () => {
  it('uses the title the operator reads, renamed or not', () => {
    const titled = { ...panel('a', at(0, 0, 6, 4)), title: 'RAM, big' }

    expect(refusedPanelTitle([titled], 'a')).toBe('RAM, big')
    expect(refusedPanelTitle([panel('a', at(0, 0, 6, 4))], 'a')).toBe('Memory')
  })

  it('has nothing to say when nothing stands refused', () => {
    const panels = [panel('a', at(0, 0, 6, 4))]

    expect(refusedPanelTitle(panels, null)).toBeNull()
    expect(refusedPanelTitle(panels, 'a-panel-since-removed')).toBeNull()
  })
})

describe('adding a panel from the palette', () => {
  it('places it in the first free slot, so nothing has to be aimed at', () => {
    // The left half of the top rows is taken; reading order puts the new panel
    // immediately to its right rather than below everything.
    const outcome = addPanel([panel('a', at(0, 0, 6, 3))], 'gpu-power')

    expect(outcome).toMatchObject({ status: 'added' })
    if (outcome.status !== 'added') return
    expect(outcome.panels).toHaveLength(2)
    expect(outcome.panels[1].geometry).toEqual({ x: 6, y: 0, ...defaultPanelSize('gpu-power') })
  })

  it('adds it at the size its type asks for', () => {
    const outcome = addPanel([], 'logs')

    expect(outcome.status === 'added' && outcome.panels[0].geometry).toEqual({
      x: 0,
      y: 0,
      ...defaultPanelSize('logs'),
    })
  })

  it('leaves it following the page, so it renders on any host', () => {
    // A panel pinned at birth would name a target the operator never chose,
    // and would be wrong on the next machine the layout is opened on.
    const outcome = addPanel([], 'gpu-power')

    expect(outcome.status === 'added' && outcome.panels[0]).toMatchObject({
      type: 'gpu-power',
      binding: FOLLOW,
      window: DEFAULT_TIME_WINDOW,
    })
    // No title: the type's default is used, so renaming a default later
    // reaches panels an operator added but never renamed.
    expect(outcome.status === 'added' && 'title' in outcome.panels[0]).toBe(false)
  })

  it('gives the panel an id no other panel on the page holds', () => {
    const first = addPanel([], 'gpu-power')
    const second = first.status === 'added' ? addPanel(first.panels, 'gpu-power') : first

    expect(second.status === 'added' && second.panels.map((p) => p.id)).toEqual([
      'gpu-power',
      'gpu-power-2',
    ])
  })

  it('refuses when the page has no room, and changes nothing', () => {
    // The refusal is per panel size rather than per page: what is full is the
    // space this panel would need, which is the only thing the operator can act
    // on.
    const full = [panel('a', at(0, 0, GRID_COLUMNS, GRID_MAX_ROWS))]

    expect(addPanel(full, 'gpu-power')).toEqual({ status: 'out-of-room' })
  })
})

describe('removing a panel', () => {
  it('drops the one named and leaves the rest where they are', () => {
    const panels = [panel('a', at(0, 0, 6, 4)), panel('b', at(6, 0, 6, 4))]

    expect(removePanel(panels, 'a')).toEqual([panels[1]])
  })

  it('hands back the very same list when the page has no such panel', () => {
    const panels = [panel('a', at(0, 0, 6, 4))]

    expect(removePanel(panels, 'ghost')).toBe(panels)
  })
})

describe('putting a removed panel back', () => {
  const restored = (outcome: ReturnType<typeof restorePanel>) => {
    if (outcome.status !== 'restored') throw new Error(`expected restored, got ${outcome.status}`)
    return outcome.panels
  }

  it('returns it to its own cells and its own place in the list', () => {
    const panels = [panel('a', at(0, 0, 6, 4)), panel('b', at(6, 0, 6, 4)), panel('c', at(0, 4, 12, 4))]

    const back = restored(restorePanel(removePanel(panels, 'b'), { panel: panels[1], index: 1 }))

    expect(back).toEqual(panels)
    expect(sessionIsDirty(panels, back)).toBe(false)
  })

  it('keeps its title, binding, window, form and series', () => {
    const pinned: DashboardPanel = {
      ...panel('a', at(0, 0, 6, 4)),
      title: 'Node 3 RAM',
      binding: { kind: 'gpu', index: 1 },
      window: '15m',
      form: 'stacked',
      series: ['gpu', 'cpu'],
    }

    const [back] = restored(restorePanel([], { panel: pinned, index: 0 }))
    expect(back).toBe(pinned)

    // Its cells and its id both taken since: a new place and name, the rest its own.
    const taken = panel('a', at(0, 0, 6, 4))
    const [moved] = restored(restorePanel([taken], { panel: pinned, index: 0 }))
    expect(moved).toEqual({ ...pinned, id: moved.id, geometry: at(6, 0, 6, 4) })
  })

  it('goes to the first free slot of its size when its own cells are taken', () => {
    const removed = panel('a', at(0, 0, 6, 4))
    const newcomer = panel('b', at(0, 0, 6, 4))

    const back = restored(restorePanel([newcomer], { panel: removed, index: 0 }))

    expect(back.map((p) => [p.id, p.geometry])).toEqual([
      ['a', at(6, 0, 6, 4)],
      ['b', at(0, 0, 6, 4)],
    ])
  })

  it('reports out of room when nothing of its size is free', () => {
    const removed = panel('a', at(0, 0, 6, 4))
    const full = [panel('b', at(0, 0, GRID_COLUMNS, GRID_MAX_ROWS))]

    expect(restorePanel(full, { panel: removed, index: 0 })).toEqual({ status: 'out-of-room' })
  })

  it('takes a fresh id when a panel added since holds its own, and says which', () => {
    const removed = panel('memory', at(0, 0, 6, 4))
    const added = panel('memory', at(6, 0, 6, 4))

    const outcome = restorePanel([added], { panel: removed, index: 1 })

    expect(restored(outcome).map((p) => p.id)).toEqual(['memory', 'memory-2'])
    expect(outcome).toMatchObject({ panelId: 'memory-2' })
  })

  it('says it came back under its own id when that is still free', () => {
    const removed = panel('memory', at(0, 0, 6, 4))

    expect(restorePanel([], { panel: removed, index: 0 })).toMatchObject({ panelId: 'memory' })
  })
})

describe('renaming a panel', () => {
  it('puts the operator’s own words in the title', () => {
    const [renamed] = renamePanel([panel('a', at(0, 0, 6, 4))], 'a', 'Node 3 RAM')

    expect(renamed.title).toBe('Node 3 RAM')
  })

  it('drops the title entirely when it is cleared', () => {
    // Absent, not empty: the panel goes back to reading as its type's default
    // rather than rendering a blank header, and the document says so.
    const titled = [{ ...panel('a', at(0, 0, 6, 4)), title: 'Node 3 RAM' }]

    expect('title' in renamePanel(titled, 'a', '   ')[0]).toBe(false)
  })

  it('changes nothing else about the panel', () => {
    const original = panel('a', at(0, 0, 6, 4))

    expect(renamePanel([original], 'a', 'Node 3 RAM')[0]).toEqual({
      ...original,
      title: 'Node 3 RAM',
    })
  })
})

describe('a panel’s own time window', () => {
  it('is set on that panel alone, so two can differ on one page', () => {
    const panels = [panel('a', at(0, 0, 6, 4)), panel('b', at(6, 0, 6, 4))]

    const next = setPanelWindow(panels, 'b', '15m')

    expect(next.map((p) => p.window)).toEqual([DEFAULT_TIME_WINDOW, '15m'])
  })
})

describe('a panel’s token totals', () => {
  const panels = [
    { ...panel('a', at(0, 0, 6, 4)), type: 'engine-decode-throughput' },
    panel('b', at(6, 0, 6, 4)),
  ]
  const [short] = setPanelTotals(panels, 'a', true)

  it('are made short on that panel alone, and in full again', () => {
    expect(short).toEqual({ ...panels[0], shortenTotals: true })
    expect(setPanelTotals(panels, 'a', true)[1]).toBe(panels[1])

    expect(sessionIsDirty(panels, [short, panels[1]])).toBe(true)
    expect(sessionIsDirty(panels, setPanelTotals([short, panels[1]], 'a', false))).toBe(false)
  })

  it('stay short through every other edit, also of the series they are of', () => {
    const [without] = setPanelSeries(setPanelForm([short], 'a', 'table'), 'a', ['live'])
    expect(writePanel(without)).toMatchObject({ series: ['live'], shortenTotals: true })
    const [back] = setPanelForm(
      setPanelSeries([without], 'a', ['live', 'avg', 'per-request', 'total']),
      'a',
      undefined,
    )
    expect(writePanel(back)).toEqual(writePanel(short))
    expect(renamePanel([short], 'a', 'Node 3')[0]).toHaveProperty('shortenTotals', true)
    expect(restorePanel([], { panel: short, index: 0 })).toMatchObject({ panels: [short] })
  })
})

describe('a panel’s chart type and series', () => {
  const panels = [panel('a', at(0, 0, 6, 4)), panel('b', at(6, 0, 6, 4))]

  it('changes that panel and no other', () => {
    const drawn = setPanelForm(panels, 'a', 'gauge')
    const narrowed = setPanelSeries(drawn, 'a', ['used', 'free'])

    expect(narrowed[0]).toEqual({ ...panels[0], form: 'gauge', series: ['used', 'free'] })
    expect(narrowed[1]).toBe(panels[1])
  })

  it('keeps the series and the window when the form changes', () => {
    const [chosen] = setPanelSeries(setPanelWindow(panels, 'a', '15m'), 'a', ['gpu'])
    expect(setPanelForm([chosen], 'a', 'figure')[0]).toEqual({ ...chosen, form: 'figure' })
  })

  it('stores no selection that the new form makes by itself', () => {
    const every = ['used', 'gpu', 'cpu', 'cache', 'free', 'swap', 'pressure']
    const lines = setPanelSeries(setPanelForm(panels, 'a', 'line'), 'a', every)
    expect(writePanel(lines[0]).series).toEqual(every)
    expect(writePanel(setPanelForm(lines, 'a', 'columns')[0]).series).toEqual(every)
    expect(writePanel(setPanelForm(lines, 'a', 'stacked')[0])).not.toHaveProperty('series')
  })

  it.each(PANEL_TYPE_IDS.filter((type) => selectableSeries(type).length > 0))(
    'has the operator’s series again after any other form: %s',
    (type) => {
      const forms = [undefined, ...offeredForms(type)]
      const ids = selectableSeries(type).map(({ id }) => id)
      // One bit per series, and never none.
      const subsets = Array.from({ length: 2 ** ids.length - 1 }, (_, bits) =>
        ids.filter((_, i) => (bits + 1) & (1 << i)),
      )
      for (const form of forms) {
        for (const subset of subsets) {
          const chosen = setPanelSeries(
            setPanelForm([{ ...panels[0], type }], 'a', form),
            'a',
            subset,
          )
          const what = `${subset} as ${form}`
          expect(shownSeries(chosen[0]), what).toEqual(subset)
          for (const other of forms) {
            const there = setPanelForm(chosen, 'a', other)
            const back = setPanelForm(there, 'a', form)
            expect(shownSeries(back[0]), `${what}, by way of ${other}`).toEqual(subset)
            expect(sessionIsDirty(chosen, back), `${what}, by way of ${other}`).toBe(false)

            // What is saved on the way draws the same, and says no more than
            // any build that reads this version would have written.
            const written = writePanel(there[0])
            const document = { version: DASHBOARD_SCHEMA_VERSION, pages: [{ id: 'p', panels: [written] }] }
            const [read] = parseDashboardDocument(document)!.pages[0].panels
            expect(shownSeries(read)).toEqual(shownSeries(there[0]))
            expect(written.series).toEqual(read.series)
          }
        }
      }
    },
  )

  it('goes back to automatic by dropping the form', () => {
    const back = setPanelForm(setPanelForm(panels, 'a', 'gauge'), 'a', undefined)
    expect(back[0]).not.toHaveProperty('form')
  })

  it('keeps the series in the panel type’s order, and none at all when every one is chosen', () => {
    expect(setPanelSeries(panels, 'a', ['free', 'used'])[0].series).toEqual(['used', 'free'])

    const every = ['used', 'gpu', 'cpu', 'cache', 'free', 'swap', 'pressure']
    expect(setPanelSeries(panels, 'a', every)[0]).not.toHaveProperty('series')
    expect(setPanelSeries(setPanelSeries(panels, 'a', ['gpu']), 'a', every)[0]).toEqual(panels[0])
  })
})

describe('the color of a series', () => {
  const page: ColoredPage = {
    panels: [
      { ...panel('a', at(0, 0, 6, 4)), type: 'engine-latency' },
      { ...panel('b', at(6, 0, 6, 4)), type: 'engine-latency' },
    ],
  }
  const queue = ({ panels, colors }: ColoredPage) =>
    panels.map((own) => [chosenColor(colors, own, 'queue'), colorLevel(colors, own, 'queue')])
  const preset = [presetSlot('engine-latency', 'queue'), 'preset']
  const picked = { ...page, panels: setPanelColor(page.panels, 'a', 'queue', '#0A8F6C') }

  it('changes in one panel alone', () => {
    expect(queue(picked)).toEqual([['#0A8F6C', 'panel'], preset])
    expect(picked.panels[1]).toBe(page.panels[1])
    expect(sessionIsDirty(page.panels, picked.panels)).toBe(true)
  })

  it('can be used everywhere, and then is no longer the panel’s own', () => {
    const spread = spreadPanelColor(picked, 'a', 'queue')
    expect(queue(spread)).toEqual([
      ['#0A8F6C', 'everywhere'],
      ['#0A8F6C', 'everywhere'],
    ])
    expect(sessionIsDirty(page.panels, spread.panels)).toBe(false)
    expect(sameColors(page.colors, spread.colors)).toBe(false)
    // There is nothing of its own to spread.
    expect(spreadPanelColor(page, 'a', 'queue')).toBe(page)
  })

  it('leaves another panel its own when one is used everywhere', () => {
    const both = { ...picked, panels: setPanelColor(picked.panels, 'b', 'queue', 7) }
    expect(queue(spreadPanelColor(both, 'a', 'queue'))).toEqual([
      ['#0A8F6C', 'everywhere'],
      [7, 'panel'],
    ])
  })

  it('goes back one level at a time', () => {
    const spread = spreadPanelColor(picked, 'a', 'queue')
    const again = { ...spread, panels: setPanelColor(spread.panels, 'a', 'queue', 7) }
    const once = resetSeriesColor(again, 'a', 'queue')
    expect(queue(once)[0]).toEqual(['#0A8F6C', 'everywhere'])
    const twice = resetSeriesColor(once, 'a', 'queue')
    expect(queue(twice)).toEqual([preset, preset])
    expect(sessionIsDirty(page.panels, twice.panels)).toBe(false)
    expect(sameColors(page.colors, twice.colors)).toBe(true)
    expect(resetSeriesColor(twice, 'a', 'queue')).toBe(twice)
  })

  it('stays through another form, other series, another target and an Undo', () => {
    const { panels } = picked
    const moved = repointPanel(
      setPanelSeries(setPanelForm(panels, 'a', 'area'), 'a', ['ttft']),
      'a',
      { kind: 'engine', endpoint: 'http://localhost:8000' },
    )
    expect(moved[0].colors).toEqual({ queue: '#0A8F6C' })
    const undone = restorePanel(removePanel(moved, 'a'), { panel: moved[0], index: 0 })
    expect(undone.status === 'restored' && undone.panels[0].colors).toEqual({ queue: '#0A8F6C' })
  })
})

describe('pointing a panel at a target', () => {
  it('pins it to the target the operator chose', () => {
    const [pinned] = repointPanel([panel('a', at(0, 0, 6, 4))], 'a', { kind: 'gpu', index: 2 })

    expect(pinned.binding).toEqual({ kind: 'gpu', index: 2 })
  })

  it('puts it back to following the page', () => {
    const pinned = [{ ...panel('a', at(0, 0, 6, 4)), binding: { kind: 'gpu', index: 2 } as const }]

    expect(repointPanel(pinned, 'a', FOLLOW)[0].binding).toEqual(FOLLOW)
  })

  it('is how a binding that could not be read is repaired', () => {
    const broken = [{ ...panel('a', at(0, 0, 6, 4)), binding: UNREADABLE }]

    expect(repointPanel(broken, 'a', FOLLOW)[0].binding).toEqual(FOLLOW)
  })
})

describe('whether a session holds unsaved changes', () => {
  const stored = [panel('a', at(0, 0, 6, 4)), panel('b', at(6, 0, 6, 4))]
  const moveB = (geometry: PanelGeometry) => applyLayoutChanges(stored, [{ id: 'b', geometry }])

  it('is clean when nothing was touched', () => {
    expect(sessionIsDirty(stored, stored)).toBe(false)
  })

  it('is dirty after a move or a resize', () => {
    expect(sessionIsDirty(stored, moveB(at(0, 4, 6, 4)))).toBe(true)
    expect(sessionIsDirty(stored, moveB(at(6, 0, 6, 2)))).toBe(true)
  })

  it('is clean again when a move is reverted', () => {
    const back = applyLayoutChanges(moveB(at(0, 4, 6, 4)), [{ id: 'b', geometry: at(6, 0, 6, 4) }])

    expect(back).not.toBe(stored)
    expect(sessionIsDirty(stored, back)).toBe(false)
  })

  it('is dirty after an add or a remove', () => {
    const added = addPanel(stored, 'gpu-power')
    if (added.status !== 'added') throw new Error('expected room for the panel')

    expect(sessionIsDirty(stored, added.panels)).toBe(true)
    expect(sessionIsDirty(stored, removePanel(stored, 'a'))).toBe(true)
  })

  it('is dirty when a panel is swapped for another, keeping the count', () => {
    expect(sessionIsDirty(stored, [stored[0], { ...stored[1], id: 'c' }])).toBe(true)
  })

  it('is dirty after a rename, and clean once the rename is cleared', () => {
    const renamed = renamePanel(stored, 'a', 'RAM')

    expect(sessionIsDirty(stored, renamed)).toBe(true)
    expect(sessionIsDirty(stored, renamePanel(renamed, 'a', '  '))).toBe(false)
  })

  it('is dirty after a repoint or a new window, and clean once put back', () => {
    const pinned = repointPanel(stored, 'a', { kind: 'gpu', index: 1 })

    expect(sessionIsDirty(stored, pinned)).toBe(true)
    expect(sessionIsDirty(pinned, repointPanel(pinned, 'a', { kind: 'gpu', index: 2 }))).toBe(true)
    expect(sessionIsDirty(stored, repointPanel(pinned, 'a', FOLLOW))).toBe(false)
    expect(sessionIsDirty(stored, setPanelWindow(stored, 'a', '15m'))).toBe(true)
  })

  it('is dirty after a new form or selection, and clean once put back', () => {
    const drawn = setPanelForm(stored, 'a', 'table')
    expect(sessionIsDirty(stored, drawn)).toBe(true)
    expect(sessionIsDirty(drawn, setPanelForm(drawn, 'a', 'gauge'))).toBe(true)
    expect(sessionIsDirty(stored, setPanelForm(drawn, 'a', undefined))).toBe(false)

    const narrowed = setPanelSeries(stored, 'a', ['cpu', 'gpu'])
    expect(sessionIsDirty(stored, narrowed)).toBe(true)
    expect(sessionIsDirty(narrowed, setPanelSeries(narrowed, 'a', ['gpu', 'cpu']))).toBe(false)
    expect(sessionIsDirty(stored, setPanelSeries(narrowed, 'a', ['used', 'gpu', 'cpu', 'cache', 'free', 'swap', 'pressure']))).toBe(false)
  })
})
