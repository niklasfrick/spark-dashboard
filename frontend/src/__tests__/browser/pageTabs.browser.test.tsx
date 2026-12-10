import { describe, expect, it } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NewPageControl } from '@/components/pages/NewPageControl'
import { PageTabs } from '@/components/pages/PageTabs'
import type { DashboardPage } from '@/lib/dashboard/schema'

// The tab strip in a real layout engine: the #85 acceptance criterion that
// depends on measurement. Which tabs fit is decided from measured widths on a
// ResizeObserver path, and jsdom measures every box as 0×0 — so in the unit
// project every tab always fits and the overflow menu never appears at all.
// Without this spec, a strip that hid every tab, or none, would pass there.
//
// Tailwind classes do not apply here (the browser project runs no Tailwind
// build), so a tab is as wide as its text and nothing else. That is fine and
// deliberate: the assertions are about which tabs are reachable, never about
// pixel counts.

function pages(count: number): DashboardPage[] {
  return Array.from({ length: count }, (_, index) => ({
    // Long names, so a handful of them exceed any reasonable strip.
    id: `page-${index + 1}`,
    name: `Arrangement number ${index + 1} for the wall display`,
    panels: [],
  }))
}

function Harness({ width, list, activePageId }: {
  width: number
  list: DashboardPage[]
  activePageId: string
}) {
  return (
    <div style={{ width, display: 'flex' }}>
      <PageTabs
        pages={list}
        activePageId={activePageId}
        locked={false}
        onSelect={() => {}}
        addPage={
          <NewPageControl
            pages={list}
            readOnly={false}
            locked={false}
            busy={false}
            onCreate={async () => false}
          />
        }
      />
    </div>
  )
}

/**
 * The tabs on the strip — the menu's own links are inside its list, not here.
 *
 * `queryAllByRole`, so an empty strip is an empty list rather than a throw: on a
 * narrow enough header no tab fits at all, and that is a state to assert, not an
 * error.
 */
function stripTabs(): string[] {
  const menu = screen.queryByRole('list', { name: 'More pages' })

  return within(screen.getByRole('navigation', { name: 'Pages' }))
    .queryAllByRole('link')
    .filter((tab) => !menu?.contains(tab))
    .map((tab) => tab.textContent ?? '')
}

const overflowButton = () => screen.queryByRole('button', { name: /more$/ })
const addPageButton = () => screen.getByRole('button', { name: 'Add page' })

/**
 * The overflow button whatever it reads: a count, or the page in view when no
 * tab fits. Every button in the strip except the "+".
 */
const overflowToggle = () =>
  within(screen.getByRole('navigation', { name: 'Pages' }))
    .queryAllByRole('button')
    .find((button) => button !== addPageButton())

/** The right edge of the last tab on the strip, or of the overflow button when there is one. */
function stripEnd(): number {
  const nav = screen.getByRole('navigation', { name: 'Pages' })
  const menu = screen.queryByRole('list', { name: 'More pages' })
  const tabs = within(nav)
    .queryAllByRole('link')
    .filter((tab) => !menu?.contains(tab))
  return Math.max(
    ...tabs.map((tab) => tab.getBoundingClientRect().right),
    overflowToggle()?.getBoundingClientRect().right ?? -Infinity,
  )
}

/** The space between the end of the strip and the "+". */
function gapBeforeAddPage(): number {
  return addPageButton().getBoundingClientRect().left - stripEnd()
}

/**
 * Waits for the strip to have been measured and re-rendered on it.
 *
 * Before the first ResizeObserver callback every width is unknown, which reads
 * as "everything fits" — so an assertion made too early passes on the
 * unmeasured state and proves nothing. Two frames covers the observer (which
 * runs after layout, before paint) and the render it causes.
 */
async function measured(): Promise<void> {
  // Inside `act`, because the render the observer causes is a state update the
  // test asked for — outside it React rightly complains that nobody was waiting.
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

describe('the page tabs in a real layout engine', () => {
  it('shows every page when the header has room, with no menu to open', async () => {
    const list = pages(3)
    render(<Harness width={2000} list={list} activePageId="page-1" />)
    await measured()

    expect(stripTabs()).toHaveLength(3)
    expect(overflowButton()).toBeNull()
  })

  it('puts the "+" right after the last tab, not at the far end of the header', async () => {
    // The old Pages button sat 359 px from the tabs, pushed right by the
    // strip's own `flex: 1`.
    render(<Harness width={2000} list={pages(3)} activePageId="page-1" />)
    await measured()

    expect(gapBeforeAddPage()).toBeGreaterThanOrEqual(0)
    expect(gapBeforeAddPage()).toBeLessThanOrEqual(8)
  })

  it('puts the "+" right after the overflow button when tabs overflow', async () => {
    render(<Harness width={600} list={pages(8)} activePageId="page-1" />)
    await waitFor(() => expect(overflowButton()).not.toBeNull())

    const gap =
      addPageButton().getBoundingClientRect().left - overflowButton()!.getBoundingClientRect().right
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThanOrEqual(8)
  })

  it('moves the tabs that do not fit into a menu, and keeps them one click away', async () => {
    const list = pages(8)
    render(<Harness width={600} list={list} activePageId="page-1" />)

    await waitFor(() => expect(overflowButton()).not.toBeNull())

    const visible = stripTabs()
    expect(visible.length).toBeGreaterThan(0)
    expect(visible.length).toBeLessThan(8)

    // The button says it opens something, and whether it is open.
    expect(overflowButton()!.getAttribute('aria-haspopup')).toBe('true')
    expect(overflowButton()!.getAttribute('aria-expanded')).toBe('false')

    // Nothing is lost: the strip and the menu together are still every page.
    await userEvent.click(overflowButton()!)
    expect(overflowButton()!.getAttribute('aria-expanded')).toBe('true')
    const hidden = within(await screen.findByRole('list', { name: 'More pages' }))
      .getAllByRole('link')
      .map((tab) => tab.textContent ?? '')
    expect([...visible, ...hidden].sort()).toEqual(list.map((page) => page.name).sort())
  })

  it.each([90, 300, 600, 1200])(
    'never lets the strip and the "+" run past a %ipx header',
    async (width) => {
      render(<Harness width={width} list={pages(8)} activePageId="page-1" />)
      // Measured once anything has gone into the menu.
      await waitFor(() => expect(overflowToggle()).toBeDefined())

      const nav = screen.getByRole('navigation', { name: 'Pages' }).getBoundingClientRect()
      const plus = addPageButton().getBoundingClientRect()

      expect(stripEnd()).toBeLessThanOrEqual(plus.left)
      expect(plus.left).toBeGreaterThanOrEqual(nav.left)
      expect(plus.right).toBeLessThanOrEqual(nav.right + 1)
    },
  )

  it('keeps the page being viewed on the strip when it sits past the fold', async () => {
    // The last of eight, which no prefix of the list would ever reach.
    render(<Harness width={600} list={pages(8)} activePageId="page-8" />)

    // The overflow button first: it is what proves the strip has been measured,
    // and before that every tab is on it for want of a reason not to be.
    await waitFor(() => expect(overflowButton()).not.toBeNull())
    expect(stripTabs()).toContain('Arrangement number 8 for the wall display')
  })

  it('names the page on the menu button when the header fits no tab at all', async () => {
    // A phone: the masthead and the connection badge leave the strip almost
    // nothing. A tab sliced by the clip edge would claim to say where the
    // operator is and fail, so the button says it instead.
    render(<Harness width={90} list={pages(4)} activePageId="page-2" />)

    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Arrangement number 2 for the wall display' }),
      ).not.toBeNull(),
    )
    expect(stripTabs()).toEqual([])

    // And every page, the current one included, is still in the menu.
    await userEvent.click(
      screen.getByRole('button', { name: 'Arrangement number 2 for the wall display' }),
    )
    expect(
      within(await screen.findByRole('list', { name: 'More pages' })).getAllByRole('link'),
    ).toHaveLength(4)
  })

  it('gives the tabs back when the header is widened again', async () => {
    const list = pages(8)
    const { rerender } = render(<Harness width={600} list={list} activePageId="page-1" />)
    await waitFor(() => expect(overflowButton()).not.toBeNull())

    rerender(<Harness width={4000} list={list} activePageId="page-1" />)

    await waitFor(() => expect(stripTabs()).toHaveLength(8))
    expect(overflowButton()).toBeNull()
    // And the "+" follows them out, still beside the last tab.
    expect(gapBeforeAddPage()).toBeGreaterThanOrEqual(0)
    expect(gapBeforeAddPage()).toBeLessThanOrEqual(8)
  })
})
