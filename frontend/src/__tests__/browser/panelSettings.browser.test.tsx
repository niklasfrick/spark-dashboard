import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { GridPageEditor } from '@/components/grid/GridPageEditor'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { GRID_MAX_ROWS, type PanelGeometry } from '@/lib/dashboard/grid'
import type { PanelType } from '@/lib/dashboard/panels'
import { DEFAULT_TIME_WINDOW, type DashboardPage } from '@/lib/dashboard/schema'
import { dragPanelBy, measuredPanel } from '@/test/gridEngine'

// A panel's settings, opened from the gear on its frame, in a real layout
// engine. They used to be a row inserted above the grid, which took its height
// from the grid: the row height is the grid's height divided by its rows, so
// opening them resized every panel on the page (48 px of grid at 1440 × 900).
// Now they are a dialog beside the gear, and the grid must not move at all.
//
// Both questions are about real geometry, which jsdom measures as 0×0. The
// browser project runs no Tailwind build, so the harness lays the page out
// inline, as the app's main area would.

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

/** A full page, with Network in the bottom-right cell — the corner a dialog
 *  opened below and to the right of its gear would leave the screen from. */
const CONTENT = page([
  ['cpu', 'cpu-utilization', { x: 0, y: 0, w: 6, h: 4 }],
  ['memory', 'memory', { x: 6, y: 0, w: 6, h: 4 }],
  ['power', 'gpu-power', { x: 0, y: 4, w: 9, h: 4 }],
  ['network', 'network-io', { x: 9, y: 6, w: 3, h: 2 }],
])

/** The app's main area: the whole viewport, less the page's padding. */
function Harness() {
  return (
    <MetricsStoreProvider>
      <div
        style={{
          position: 'fixed',
          inset: 0,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
        }}
      >
        <GridPageEditor page={CONTENT} readOnly={false} onSave={async () => 'saved' as const} />
      </div>
    </MetricsStoreProvider>
  )
}

/** Waits for the grid to have the row height its container gives it, and for
 *  no panel to be moving to it. */
async function atRest(container: HTMLElement): Promise<void> {
  await waitFor(() => {
    const grid = container.querySelector<HTMLElement>('.grid-stack')!
    const { height } = grid.parentElement!.getBoundingClientRect()
    expect(grid.style.getPropertyValue('--gs-cell-height')).toBe(
      `${Math.floor(height / GRID_MAX_ROWS)}px`,
    )
    for (const item of container.querySelectorAll('.grid-stack-item')) {
      expect(item.getAnimations()).toEqual([])
    }
  })
}

/** Two frames: whatever the dialog does to place itself has been laid out. */
async function frames(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

type Box = Pick<DOMRect, 'top' | 'left' | 'width' | 'height'>

/** Where the grid and every panel on it are, to the pixel. Copied out of each
 *  `DOMRect`, whose fields are getters that an equality check would not see. */
function geometry(container: HTMLElement): Record<string, Box> {
  const box = (element: Element): Box => {
    const { top, left, width, height } = element.getBoundingClientRect()
    return { top, left, width, height }
  }
  const grid = container.querySelector<HTMLElement>('.grid-stack')!
  const boxes: Record<string, Box> = { grid: box(grid.parentElement!) }
  for (const item of container.querySelectorAll<HTMLElement>('.grid-stack-item')) {
    boxes[item.getAttribute('gs-id')!] = box(item)
  }
  return boxes
}

const VIEWPORT = { width: 1440, height: 900 }
let restoreViewport = { width: 0, height: 0 }

beforeAll(async () => {
  restoreViewport = { width: window.innerWidth, height: window.innerHeight }
  await browserPage.viewport(VIEWPORT.width, VIEWPORT.height)
})

afterAll(async () => {
  await browserPage.viewport(restoreViewport.width, restoreViewport.height)
})

describe('a panel’s settings in a real layout engine', () => {
  it('open beside the gear without moving the grid, whole on screen from the bottom-right cell', async () => {
    const { container } = render(<Harness />)
    await waitFor(() => expect(container.querySelectorAll('.grid-stack-item')).toHaveLength(4))
    await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    await atRest(container)
    const before = geometry(container)

    const gear = screen.getByRole('button', { name: 'Configure Network' })
    await userEvent.click(gear)
    const dialog = await screen.findByRole('dialog', { name: 'Network settings' })
    await frames()

    // The grid and every panel on it are exactly where they were.
    expect(geometry(container)).toEqual(before)

    // The whole dialog is inside the viewport…
    const box = dialog.getBoundingClientRect()
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(window.innerWidth)
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight)

    // …beside the gear it was opened from rather than somewhere on the page…
    const anchor = gear.getBoundingClientRect()
    expect(Math.abs(box.right - anchor.right)).toBeLessThanOrEqual(8)
    expect(Math.min(Math.abs(box.top - anchor.bottom), Math.abs(anchor.top - box.bottom)))
      .toBeLessThanOrEqual(8)

    // …and Done, at its bottom, is what a click there lands on.
    const done = within(dialog).getByRole('button', { name: 'Done' })
    const at = done.getBoundingClientRect()
    expect(done.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)))
      .toBe(true)

    await userEvent.click(done)
    await frames()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(geometry(container)).toEqual(before)
  })

  it('close when a drag begins, so they never float over a panel in flight', async () => {
    const { container } = render(<Harness />)
    await waitFor(() => expect(container.querySelectorAll('.grid-stack-item')).toHaveLength(4))
    await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    await atRest(container)

    await userEvent.click(screen.getByRole('button', { name: 'Configure CPU' }))
    await screen.findByRole('dialog', { name: 'CPU settings' })

    const item = await measuredPanel(container, 'memory')
    act(() => dragPanelBy(item, 0, 10))

    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
