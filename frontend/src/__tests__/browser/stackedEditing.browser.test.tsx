import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { page as browserPage, userEvent } from 'vitest/browser'
import { render, waitFor, within } from '@testing-library/react'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { FOLLOW } from '@/lib/dashboard/bindings'
import type { PanelGeometry } from '@/lib/dashboard/grid'
import type { PanelType } from '@/lib/dashboard/panels'
import { DEFAULT_TIME_WINDOW, type DashboardPage } from '@/lib/dashboard/schema'
import { dragPanelBy, expectReadingOrderStack, panelGeometry } from '@/test/gridEngine'
import { EditorUnderHeader } from '@/test/EditorUnderHeader'

// Editing a page on a phone, in a real layout engine at a real phone's width.
//
// Where a panel added or removed in the column ends up, and whether the operator
// gets to see it, are questions of layout that jsdom cannot answer.

const PHONE = { width: 390, height: 844 }
let restoreViewport = { width: 0, height: 0 }

beforeAll(() => {
  restoreViewport = { width: window.innerWidth, height: window.innerHeight }
})

beforeEach(() => browserPage.viewport(PHONE.width, PHONE.height))

afterAll(async () => {
  await browserPage.viewport(restoreViewport.width, restoreViewport.height)
})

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

/**
 * Taller stacked than a phone screen, with a hole the size of a GPU power
 * panel between the two top panels — the first free slot on the page, and
 * second in reading order, so a panel added there belongs near the top of the
 * column rather than at the end of it.
 *
 * Stored out of reading order, as edits leave a page: the SLO panel comes
 * first in the list, so the engine holds its element before the others.
 */
const CONTENT = page([
  ['slo', 'engine-slo-goodput', { x: 0, y: 3, w: 12, h: 2 }],
  ['cpu', 'cpu-utilization', { x: 0, y: 0, w: 6, h: 3 }],
  ['mem', 'memory', { x: 9, y: 0, w: 3, h: 3 }],
  ['disk', 'disk-io', { x: 0, y: 5, w: 12, h: 3 }],
])

/** The page with a GPU power panel in the first free slot, as the palette adds it. */
const WITH_POWER: DashboardPage = {
  ...CONTENT,
  panels: [
    ...CONTENT.panels,
    {
      id: 'gpu-power',
      type: 'gpu-power',
      geometry: { x: 6, y: 0, w: 3, h: 3 },
      binding: FOLLOW,
      window: DEFAULT_TIME_WINDOW,
    },
  ],
}

/** The app on a phone, where everything under the header scrolls. */
function Harness() {
  return (
    <MetricsStoreProvider>
      <div data-testid="scroller" style={{ height: 700, overflowY: 'auto' }}>
        <EditorUnderHeader page={CONTENT} readOnly={false} onSave={async () => 'saved' as const} />
      </div>
    </MetricsStoreProvider>
  )
}

/** Renders the page, waits for the column, and opens an edit session on it. */
async function editStacked() {
  const view = render(<Harness />)
  await waitFor(() => {
    const items = view.container.querySelectorAll('.grid-stack-item')
    expect(items).toHaveLength(CONTENT.panels.length)
    expectReadingOrderStack(view.container, CONTENT)
  })
  await userEvent.click(view.getByRole('button', { name: 'Edit layout' }))
  await waitFor(() => expect(view.getByRole('button', { name: 'Save layout' })).toBeTruthy())
  return view
}

/** Every box that lies even partly outside the viewport, by its text. */
function offscreen(elements: Iterable<Element>): string[] {
  return [...elements]
    .filter((element) => {
      const box = element.getBoundingClientRect()
      return (
        box.left < 0 || box.right > window.innerWidth || box.top < 0 || box.bottom > window.innerHeight
      )
    })
    .map((element) => (element.textContent ?? '').trim().slice(0, 40))
}

describe('editing a page stacked on a 390 px screen', () => {
  it('keeps the edit bar and the palette on screen', async () => {
    const { getByRole } = await editStacked()
    const bar = getByRole('button', { name: 'Save layout' }).closest('div')!.parentElement!

    expect(offscreen(bar.querySelectorAll('button, p'))).toEqual([])

    await userEvent.click(getByRole('button', { name: 'Add panel' }))
    const palette = getByRole('dialog', { name: 'Panel palette' })

    expect(offscreen([palette])).toEqual([])
    expect(offscreen(bar.querySelectorAll('button, p'))).toEqual([])
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
  })

  it('offers nothing to resize, and nothing the grid engine would drag', async () => {
    const { container, getByText } = await editStacked()

    getByText('Hold a header to move it. Resize on a wider screen.')
    const visibleHandles = [...container.querySelectorAll('.ui-resizable-handle')].filter(
      (handle) => getComputedStyle(handle).display !== 'none',
    )
    expect(visibleHandles).toEqual([])

    // The mouse events that drag a panel on a desktop go nowhere. The column's
    // own drag is `phoneOrder.browser.test.tsx`.
    const item = container.querySelector<HTMLElement>('[gs-id="disk"]')!
    dragPanelBy(item, 0, -200)
    expectReadingOrderStack(container, CONTENT)
  })

  it('stacks an added panel in its reading-order turn, and scrolls it into view', async () => {
    const { container, getByRole, getByTestId } = await editStacked()
    // The operator is at the bottom of the column, far from where the panel
    // will land.
    const column = getByTestId('scroller')
    column.scrollTop = column.scrollHeight
    await waitFor(() => expect(column.scrollTop).toBeGreaterThan(0))

    await userEvent.click(getByRole('button', { name: 'Add panel' }))
    await userEvent.click(
      within(getByRole('dialog', { name: 'Panel palette' })).getByRole('button', {
        name: 'GPU power',
      }),
    )

    await waitFor(() => {
      expectReadingOrderStack(container, WITH_POWER)
      const added = container.querySelector('[gs-id="gpu-power"]')!.getBoundingClientRect()
      const view = column.getBoundingClientRect()
      expect(added.top).toBeGreaterThanOrEqual(view.top - 1)
      expect(added.bottom).toBeLessThanOrEqual(view.bottom + 1)
    })
  })

  it('closes the gap a removed panel leaves, and Undo puts it back in its turn', async () => {
    const { container, getByRole } = await editStacked()

    // The header has no room for a bin here, so the settings have the way out.
    await userEvent.click(getByRole('button', { name: 'Configure Memory' }))
    await userEvent.click(
      within(getByRole('dialog', { name: 'Memory settings' })).getByRole('button', {
        name: 'Remove panel',
      }),
    )
    await waitFor(() =>
      expectReadingOrderStack(container, {
        ...CONTENT,
        panels: CONTENT.panels.filter((panel) => panel.id !== 'mem'),
      }),
    )
    // The SLO panel has moved up to where the removed panel was, and its own
    // controls still answer there.
    await userEvent.click(getByRole('button', { name: 'Configure SLO goodput' }))
    const settings = getByRole('dialog', { name: 'SLO goodput settings' })
    await userEvent.click(within(settings).getByRole('button', { name: 'Done' }))

    await userEvent.click(getByRole('button', { name: 'Undo' }))
    await waitFor(() => expectReadingOrderStack(container, CONTENT))
  })

  it('gives every panel its desktop cells when widened, the added one too', async () => {
    const { container, getByRole } = await editStacked()
    await userEvent.click(getByRole('button', { name: 'Add panel' }))
    await userEvent.click(
      within(getByRole('dialog', { name: 'Panel palette' })).getByRole('button', {
        name: 'GPU power',
      }),
    )
    await waitFor(() => expectReadingOrderStack(container, WITH_POWER))

    await browserPage.viewport(1280, 800)

    await waitFor(() => {
      const cells = panelGeometry(container)
      for (const panel of WITH_POWER.panels) {
        expect(cells.get(panel.id), panel.id).toEqual(panel.geometry)
      }
    })
  })
})
