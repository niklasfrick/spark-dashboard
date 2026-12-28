import { afterEach, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { act, render, waitFor } from '@testing-library/react'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { FOLLOW } from '@/lib/dashboard/bindings'
import type { PanelGeometry } from '@/lib/dashboard/grid'
import { defaultDashboardDocument } from '@/lib/dashboard/preset'
import { DEFAULT_TIME_WINDOW, type DashboardPage } from '@/lib/dashboard/schema'
import type { PanelType } from '@/lib/dashboard/panels'
import { dragPanelBy, measuredPanel, panelGeometry, resizePanelBy } from '@/test/gridEngine'
import { EditorUnderHeader } from '@/test/EditorUnderHeader'

// Out of room, in a real layout engine (#83). Everything about this is
// measurement: the engine refuses a move by simulating it and keeping the old
// layout, and telling that apart from a drag the operator simply took back
// needs the pixels the panel was left on. jsdom measures every box as 0×0, so
// this can only be shown here.
//
// Deliberately one case. Drag, resize, save-reload and stacking are the #87
// suite; this is the criterion that is #83's own, and the fiddliest interaction
// in the rework.
//
// How a gesture is driven — mouse events, not pointer events — belongs to
// `test/gridEngine.ts`, which every spec that drives a real grid shares.

function page(panels: Array<[string, PanelType, PanelGeometry]>): DashboardPage {
  return {
    id: 'p',
    name: 'P',
    panels: panels.map(([id, type, geometry]) => ({
      id,
      type,
      geometry,
      binding: FOLLOW,
      window: DEFAULT_TIME_WINDOW,
    })),
  }
}

function Harness({ content }: { content: DashboardPage }) {
  return (
    <MetricsStoreProvider>
      <div style={{ width: '100%', height: 480 }}>
        <EditorUnderHeader page={content} readOnly={false} onSave={async () => 'saved' as const} />
      </div>
    </MetricsStoreProvider>
  )
}

describe('a move the page has no room for', () => {
  it('is refused, and says so instead of snapping back in silence', async () => {
    // A page filled to its cap, and filled unevenly, so there is nothing the
    // engine could swap or push to make the move work.
    const content = page([
      ['top', 'cpu-utilization', { x: 0, y: 0, w: 12, h: 4 }],
      ['bottom', 'memory', { x: 0, y: 4, w: 6, h: 4 }],
      ['beside', 'gpu-utilization', { x: 6, y: 4, w: 6, h: 4 }],
    ])
    const { container, getByRole, queryByRole } = render(<Harness content={content} />)

    await waitFor(() => expect(container.querySelectorAll('.grid-stack-item')).toHaveLength(3))
    act(() => getByRole('button', { name: 'Edit layout' }).click())
    await waitFor(() => expect(getByRole('button', { name: 'Save layout' })).toBeTruthy())

    // Nothing has been refused yet, so nothing is being said about room.
    expect(queryByRole('alert')).toBeNull()

    // Half its own height is two of the four rows it covers: enough to run the
    // page past its cap, whatever the measured row height turned out to be.
    const item = await measuredPanel(container, 'bottom')
    act(() => dragPanelBy(item, 0, item.offsetHeight / 2))

    await waitFor(() => {
      expect(getByRole('alert').textContent).toMatch(/No room for “Memory” there/)
      expect(getByRole('alert').textContent).toMatch(/8 rows tall/)
    })

    // And the panel is still where it was: a refused move changes nothing.
    expect(container.querySelector('[gs-id="bottom"]')?.getAttribute('gs-y')).toBe('4')
  })

  it('says nothing when the page reflowed around the drop, which is most drags', async () => {
    // The engine swaps and pushes neighbours out of the way, so a panel rarely
    // ends on the exact cells it was dropped on. That is a successful drag, and
    // an operator who is told the page is full after every one of them stops
    // reading the message that matters.
    const content = page([
      ['top', 'cpu-utilization', { x: 0, y: 0, w: 12, h: 4 }],
      ['bottom', 'memory', { x: 0, y: 4, w: 12, h: 4 }],
    ])
    const { container, getByRole, queryByRole } = render(<Harness content={content} />)

    await waitFor(() => expect(container.querySelectorAll('.grid-stack-item')).toHaveLength(2))
    act(() => getByRole('button', { name: 'Edit layout' }).click())

    // Upward onto the panel above, by the whole of its own height: the top
    // half of a page whose halves are the same size, which is room the page
    // does have — once the engine has moved the other panel into the bottom.
    const item = await measuredPanel(container, 'bottom')
    act(() => dragPanelBy(item, 0, -item.offsetHeight))

    await waitFor(() => {
      expect(container.querySelector('[gs-id="bottom"]')?.getAttribute('gs-y')).not.toBe('4')
    })
    expect(queryByRole('alert')).toBeNull()
  })
})

describe('a resize the page has no room for', () => {
  it('is refused with the same message a move gets', async () => {
    // The bottom panel already reaches the last row, so there is nothing below
    // it to grow into.
    const content = page([
      ['top', 'cpu-utilization', { x: 0, y: 0, w: 12, h: 4 }],
      ['bottom', 'memory', { x: 0, y: 4, w: 6, h: 4 }],
      ['beside', 'gpu-utilization', { x: 6, y: 4, w: 6, h: 4 }],
    ])
    const { container, getByRole } = render(<Harness content={content} />)

    await waitFor(() => expect(container.querySelectorAll('.grid-stack-item')).toHaveLength(3))
    act(() => getByRole('button', { name: 'Edit layout' }).click())

    // The corner the library makes resizable in edit mode, pulled down by half
    // the panel — two more rows the page does not have.
    const item = await measuredPanel(container, 'bottom')
    act(() => resizePanelBy(item, 0, item.offsetHeight / 2))

    await waitFor(() => {
      expect(getByRole('alert').textContent).toMatch(/No room for “Memory” there/)
    })
    // Still four of the page's eight rows: it had nothing to give. Measured
    // against the grid rather than in pixels, since the row height is whatever
    // dividing the container came to.
    const grid = container.querySelector('.grid-stack')!.getBoundingClientRect()
    expect(item.offsetHeight).toBeLessThan(grid.height * 0.6)
  })
})

describe('a removed panel', () => {
  it('leaves nothing on its cells over a panel moved there', async () => {
    // Wide enough to hold the whole grid: a point outside the viewport hits
    // nothing at all, which would pass for nothing being there.
    const restore = { width: window.innerWidth, height: window.innerHeight }
    await browserPage.viewport(1024, 768)
    try {
      // The panel that moves comes first in the page, so it is drawn under
      // anything the removed one leaves behind.
      const content = page([
        ['left', 'cpu-utilization', { x: 0, y: 0, w: 6, h: 4 }],
        ['right', 'memory', { x: 6, y: 0, w: 6, h: 4 }],
      ])
      const { container, getByRole } = render(<Harness content={content} />)

      await waitFor(() => expect(container.querySelectorAll('.grid-stack-item')).toHaveLength(2))
      act(() => getByRole('button', { name: 'Edit layout' }).click())
      const left = await measuredPanel(container, 'left')
      const cells = (await measuredPanel(container, 'right')).getBoundingClientRect()

      // Async, so the grid has let go of the removed panel before the drag.
      await act(async () => getByRole('button', { name: 'Remove Memory' }).click())
      // Past the right edge: the engine stops it on the removed panel's cells,
      // the last a panel this wide fits on.
      act(() => dragPanelBy(left, cells.width * 1.5, 0))
      await waitFor(() => expect(left.getAttribute('gs-x')).toBe('6'))

      const hit = document.elementFromPoint(
        cells.left + cells.width / 2,
        cells.top + cells.height / 2,
      )
      expect(hit?.closest('[gs-id]')?.getAttribute('gs-id')).toBe('left')
    } finally {
      await browserPage.viewport(restore.width, restore.height)
    }
  })
})

describe('Discard', () => {
  const cellsOf = (container: HTMLElement) => Object.fromEntries(panelGeometry(container))

  it('puts the shipped page back after two of its panels changed places', async () => {
    const [preset] = defaultDashboardDocument().pages
    const stored = Object.fromEntries(preset.panels.map(({ id, geometry }) => [id, geometry]))
    const { container, getByRole } = render(<Harness content={preset} />)

    await waitFor(() => expect(cellsOf(container)).toEqual(stored))
    act(() => getByRole('button', { name: 'Edit layout' }).click())
    const latency = await measuredPanel(container, 'latency')
    act(() => dragPanelBy(latency, latency.offsetWidth, 0))
    await waitFor(() =>
      expect(cellsOf(container)).toEqual({
        ...stored,
        latency: stored.requests,
        requests: stored.latency,
      }),
    )

    await act(async () => getByRole('button', { name: 'Discard' }).click())
    await act(async () => getByRole('button', { name: 'Discard changes' }).click())

    await waitFor(() => expect(cellsOf(container)).toEqual(stored))
  })

  it('and a removal leave two panels stored on the same cells where the grid put them', async () => {
    const content = page([
      ['left', 'cpu-utilization', { x: 0, y: 0, w: 6, h: 4 }],
      ['over', 'memory', { x: 3, y: 0, w: 6, h: 4 }],
      ['corner', 'network-io', { x: 9, y: 6, w: 3, h: 2 }],
    ])
    const { container, getByRole } = render(<Harness content={content} />)

    await waitFor(() => expect(container.querySelectorAll('.grid-stack-item')).toHaveLength(3))
    const { corner, ...apart } = cellsOf(container)
    // One above the other: the page is stored with both in the first row.
    expect([apart.left.y, apart.over.y].sort()).toEqual([0, 4])

    act(() => getByRole('button', { name: 'Edit layout' }).click())
    await act(async () => getByRole('button', { name: 'Remove Network' }).click())
    await waitFor(() => expect(cellsOf(container)).toEqual(apart))

    await act(async () => getByRole('button', { name: 'Discard' }).click())
    await act(async () => getByRole('button', { name: 'Discard changes' }).click())
    await waitFor(() => expect(cellsOf(container)).toEqual({ ...apart, corner }))
  })
})

describe('a session open when the window narrows', () => {
  const desktop = { width: window.innerWidth, height: window.innerHeight }
  afterEach(() => browserPage.viewport(desktop.width, desktop.height))

  it('goes on with nothing to drag, and can still be saved', async () => {
    const content = page([
      ['top', 'cpu-utilization', { x: 0, y: 0, w: 6, h: 4 }],
      ['bottom', 'memory', { x: 6, y: 0, w: 6, h: 4 }],
    ])
    const { container, getByRole } = render(<Harness content={content} />)

    await waitFor(() => expect(container.querySelectorAll('.grid-stack-item')).toHaveLength(2))
    act(() => getByRole('button', { name: 'Edit layout' }).click())
    await waitFor(() => {
      expect(container.querySelector('.grid-stack')?.classList.contains('grid-stack-static')).toBe(
        false,
      )
    })

    await browserPage.viewport(360, 800)

    await waitFor(() => {
      // Static again, so the stacked column cannot be dragged into an
      // arrangement that has nothing to do with the desktop one…
      expect(container.querySelector('.grid-stack')?.classList.contains('grid-stack-static')).toBe(
        true,
      )
    })
    // …while the session goes on editing the desktop one, which is what a save
    // from here writes.
    expect(getByRole('button', { name: 'Save layout' })).toBeEnabled()
    expect(getByRole('button', { name: 'Discard' })).toBeTruthy()
  })
})
