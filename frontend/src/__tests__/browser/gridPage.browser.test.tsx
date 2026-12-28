import { afterEach, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { render, waitFor } from '@testing-library/react'
import { GridPage } from '@/components/grid/GridPage'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { GRID_MAX_ROWS, type PanelGeometry } from '@/lib/dashboard/grid'
import { defaultDashboardDocument } from '@/lib/dashboard/preset'
import { DEFAULT_TIME_WINDOW, type DashboardPage } from '@/lib/dashboard/schema'
import type { PanelType } from '@/lib/dashboard/panels'
import { expectReadingOrderStack, panelGeometry } from '@/test/gridEngine'

// The real grid engine, which only a real layout engine can drive: the #79
// acceptance criteria that depend on measurement. Fit-to-viewport (row height
// divided out of a measured container) runs on a ResizeObserver path that jsdom
// never fires, and a phone's column is a stylesheet. Drag, resize and the row
// cap are edit-mode behavior and belong to the #87 suite.
//
// Tailwind classes do not apply here (the browser project runs no Tailwind
// build), so assertions read the engine's own geometry — element rects and the
// gs-* attributes — never the product styling.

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

const VIEWPORT = { width: window.innerWidth, height: window.innerHeight }

/** The page is a column below 640 px of window, not of the page's own box. */
const windowOf = (width: number, height = 800) => browserPage.viewport(width, height)

afterEach(() => windowOf(VIEWPORT.width, VIEWPORT.height))

function Harness({ height, content }: { height: number; content: DashboardPage }) {
  return (
    <MetricsStoreProvider>
      <div style={{ width: '100%', height }}>
        {/* Keyed by page, as the application keys the editor around it: a
            different page is a fresh grid. */}
        <GridPage key={content.id} page={content} />
      </div>
    </MetricsStoreProvider>
  )
}

describe('the grid page in a real layout engine', () => {
  it('fits the viewport: the measured container height is divided into rows, and a full page does not overflow', async () => {
    const content = page([
      ['top', 'cpu-utilization', { x: 0, y: 0, w: 12, h: 4 }],
      ['bottom', 'memory', { x: 0, y: 4, w: 12, h: 4 }],
    ])
    const { container } = render(<Harness height={480} content={content} />)

    await waitFor(() => {
      const items = [...container.querySelectorAll('.grid-stack-item')]
      expect(items).toHaveLength(2)
      const outer = container.querySelector('.grid-stack')!.getBoundingClientRect()
      const bottoms = items.map((el) => el.getBoundingClientRect().bottom)
      // Filled to the bottom row — proof the row height came from the measured
      // 480px, not from the pre-measurement fallback (which would give 640).
      expect(Math.max(...bottoms) - outer.top).toBeLessThanOrEqual(481)
      expect(Math.max(...bottoms) - outer.top).toBeGreaterThan(432) // 90% of 480
    })
  })

  it('lays the shipped preset out to fill a desktop, and stacks it on a phone', async () => {
    // The preset's own acceptance criteria (#86), which only a layout engine
    // can answer: a fresh install fits the viewport without scrolling, and the
    // same document is one readable column on a phone.
    const [preset] = defaultDashboardDocument().pages
    await windowOf(1440)
    const { container } = render(<Harness height={800} content={preset} />)

    await waitFor(() => {
      const items = [...container.querySelectorAll('.grid-stack-item')]
      expect(items).toHaveLength(preset.panels.length)
      const outer = container.querySelector('.grid-stack')!.getBoundingClientRect()
      const filled = Math.max(...items.map((el) => el.getBoundingClientRect().bottom)) - outer.top
      // Reaches the bottom row and does not pass it: the preset tiles the grid
      // exactly, so "fills the viewport" and "does not scroll" are one check.
      expect(filled).toBeLessThanOrEqual(801)
      expect(filled).toBeGreaterThan(720)
    })

    await windowOf(390)
    await waitFor(() => expectReadingOrderStack(container, preset))
  })

  it('keeps every panel subtree mounted through the engine’s DOM manipulation', async () => {
    const content = page([['only', 'memory', { x: 0, y: 0, w: 6, h: 4 }]])
    const { container, getByRole } = render(
      <Harness height={480} content={content} />,
    )

    await waitFor(() => {
      // The panel content rendered through the portal, inside the engine's own
      // item element — the frame carries its accessible name.
      expect(getByRole('region', { name: 'Memory' })).toBeTruthy()
      expect(container.querySelector('.grid-stack-item .grid-stack-item-content')).toBeTruthy()
    })
  })
})

describe('a full page put back as it was, as Discard does', () => {
  const stored = {
    left: { x: 0, y: 0, w: 6, h: 5 },
    right: { x: 6, y: 0, w: 6, h: 5 },
    under: { x: 0, y: 5, w: 12, h: 3 },
  }
  const pageOf = (cells: typeof stored) =>
    page([
      ['left', 'cpu-utilization', cells.left],
      ['right', 'memory', cells.right],
      ['under', 'network-io', cells.under],
    ])
  const cellsOf = (container: HTMLElement) => Object.fromEntries(panelGeometry(container))

  it.each([
    ['two panels side by side changed places', { ...stored, left: stored.right, right: stored.left }],
    [
      'a wide panel went over the two',
      {
        left: { ...stored.left, y: 3 },
        right: { ...stored.right, y: 3 },
        under: { ...stored.under, y: 0 },
      },
    ],
    [
      'the panels took cells of each other',
      {
        left: { x: 0, y: 0, w: 4, h: 8 },
        right: { x: 4, y: 0, w: 8, h: 2 },
        under: { x: 4, y: 2, w: 8, h: 6 },
      },
    ],
  ])('has every panel in its cells after %s', async (_, moved) => {
    const { container, rerender } = render(<Harness height={480} content={pageOf(moved)} />)
    await waitFor(() => expect(cellsOf(container)).toEqual(moved))

    rerender(<Harness height={480} content={pageOf(stored)} />)

    expect(cellsOf(container)).toEqual(stored)
  })

  it('has every panel in its cells after one was made smaller for a new one', async () => {
    const smaller = pageOf({ ...stored, left: { ...stored.left, h: 2 } })
    const [added] = page([['added', 'disk-io', { x: 0, y: 2, w: 6, h: 3 }]]).panels
    const { container, rerender } = render(
      <Harness height={480} content={{ ...smaller, panels: [...smaller.panels, added] }} />,
    )
    await waitFor(() => expect(cellsOf(container)).toHaveProperty('added', added.geometry))

    rerender(<Harness height={480} content={pageOf(stored)} />)

    await waitFor(() => expect(cellsOf(container)).toEqual(stored))
  })
})

describe('a page on a phone', () => {
  it('is stacked in reading order from the first frame, however it is stored', async () => {
    await windowOf(390)
    const { container, rerender } = render(<Harness height={800} content={STORED_OUT_OF_ORDER} />)

    // Nothing has been painted yet, so this is the frame a phone shows first.
    expectReadingOrderStack(container, STORED_OUT_OF_ORDER)

    const [preset] = defaultDashboardDocument().pages
    rerender(<Harness height={800} content={preset} />)
    expectReadingOrderStack(container, preset)
  })

  it('gives every panel its authored cells back when widened, and stacks them again when narrowed', async () => {
    await windowOf(390)
    const { container } = render(<Harness height={800} content={STORED_OUT_OF_ORDER} />)

    await windowOf(1280)
    await waitFor(() => {
      const grid = container.querySelector('.grid-stack')!.getBoundingClientRect()
      const cells = panelGeometry(container)
      for (const { id, geometry } of STORED_OUT_OF_ORDER.panels) {
        expect(cells.get(id), id).toEqual(geometry)
        const box = container.querySelector(`[gs-id="${id}"]`)!.getBoundingClientRect()
        expect(box.left - grid.left, id).toBeCloseTo((geometry.x * grid.width) / 12, 0)
        expect(box.width, id).toBeCloseTo((geometry.w * grid.width) / 12, 0)
      }
    })

    await windowOf(390)
    await waitFor(() => expectReadingOrderStack(container, STORED_OUT_OF_ORDER))
  })

  it('gives a panel the height its content reads at, whatever the window has', async () => {
    await windowOf(390, 400)
    const content = page([
      ['strip', 'gpu-clock', { x: 0, y: 0, w: 12, h: 1 }],
      ['trend', 'cpu-utilization', { x: 0, y: 1, w: 12, h: 3 }],
      ['rows', 'engine-latency', { x: 0, y: 4, w: 12, h: 4 }],
    ])
    const { container } = render(<Harness height={400} content={content} />)

    const height = (id: string) =>
      container.querySelector(`[gs-id="${id}"] section`)!.getBoundingClientRect().height
    await waitFor(() => expect(height('strip')).toBe(116))
    expect(height('trend')).toBe(220)
    expect(height('rows')).toBe(300)
  })
})

describe('a page as it opens', () => {
  // Until the container has been measured the grid lays rows out at a fallback
  // height, and the first frame is painted that way. The measured height then
  // replaces it. That swap is the page arriving, not the layout changing, so no
  // panel may be seen growing or sliding into place. Later relayouts still
  // animate.

  it('takes the measured row height without animating to it', async () => {
    const [preset] = defaultDashboardDocument().pages
    await windowOf(1280)
    const { container, rerender } = render(<Harness height={800} content={preset} />)

    // The first check that sees the measured height runs in the task that
    // applied it, well inside the library's transition: a panel that is being
    // animated to it is still running that transition here.
    await waitFor(() => expect(rowHeight(container)).toBe(rowHeightFor(800)))
    expect(animatingPanels(container)).toEqual([])
    const arrived = drawnBoxes(container)
    await nextFrames()
    expect(drawnBoxes(container)).toEqual(arrived)

    // Animation is on once the page has arrived: a later change of row height,
    // such as a shorter window, still moves the panels rather than jumping.
    await waitFor(() =>
      expect(container.querySelector('.grid-stack')).toHaveClass('grid-stack-animate'),
    )
    rerender(<Harness height={600} content={preset} />)
    await waitFor(() => expect(rowHeight(container)).toBe(rowHeightFor(600)))
    expect(animatingPanels(container)).not.toEqual([])
  })
})

/** The row height the engine lays every item out with. */
function rowHeight(container: HTMLElement): string {
  return container.querySelector<HTMLElement>('.grid-stack')!.style.getPropertyValue('--gs-cell-height')
}

/** The row height that fits a page into a container this tall. */
function rowHeightFor(height: number): string {
  return `${Math.floor(height / GRID_MAX_ROWS)}px`
}

/** The panels with a transition running, by id. */
function animatingPanels(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.grid-stack-item')]
    .filter((el) => el.getAnimations().length > 0)
    .map((el) => el.getAttribute('gs-id')!)
}

/** Where every panel is drawn, by id. */
function drawnBoxes(container: HTMLElement): Record<string, number[]> {
  return Object.fromEntries(
    [...container.querySelectorAll('.grid-stack-item')].map((el) => {
      const { top, left, width, height } = el.getBoundingClientRect()
      return [el.getAttribute('gs-id')!, [top, left, width, height]]
    }),
  )
}

/** Two painted frames. */
function nextFrames(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

/**
 * A page whose panels are stored in an order that is not its reading order
 * (cpu, slo, memory, disk, net), as an operator's edits leave them.
 */
const STORED_OUT_OF_ORDER = page([
  ['memory', 'memory', { x: 0, y: 3, w: 6, h: 2 }],
  ['net', 'network-io', { x: 0, y: 5, w: 1, h: 3 }],
  ['disk', 'disk-io', { x: 6, y: 4, w: 6, h: 4 }],
  ['slo', 'engine-slo-goodput', { x: 6, y: 0, w: 6, h: 4 }],
  ['cpu', 'cpu-utilization', { x: 0, y: 0, w: 6, h: 3 }],
])
