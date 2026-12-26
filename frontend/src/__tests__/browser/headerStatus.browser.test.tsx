import '@/index.css'
import { afterEach, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { AlarmList, type Alarm } from '@/components/AlarmList'
import { AppHeader } from '@/components/AppHeader'
import { ConnectionBadge } from '@/components/ConnectionBadge'
import { PageTabs } from '@/components/pages/PageTabs'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'

const desktop = { width: window.innerWidth, height: window.innerHeight }
afterEach(() => browserPage.viewport(desktop.width, desktop.height))

const PAGES = ['Overview', 'Engines', 'Requests and logs', 'GPU memory', 'Kiosk'].map((name) => ({
  id: name,
  name,
  panels: [],
}))

// The one message that must not be shortened, beside pages that can fold.
describe('a lost connection in the header', () => {
  it.each([1920, 1280, 1200, 820])('is readable to its last word at %i px', async (width) => {
    await browserPage.viewport(width, 800)
    render(
      <MetricsStoreProvider>
        <AppHeader
          pages={() => (
            <PageTabs pages={PAGES} activePageId="Engines" locked={false} onSelect={() => {}} />
          )}
          status={<ConnectionBadge status="reconnecting" isStale />}
          editing={false}
          controlsRef={(slot) => {
            if (slot && !slot.firstChild) slot.append(controlsOf(400))
          }}
        />
      </MetricsStoreProvider>,
    )

    const text = screen.getByText(/^Connection lost\./)
    await waitFor(() => expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth))
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
  })
})

// The tabs say where the operator is, so the alarms fold into a count first.
describe('alarms beside the page tabs', () => {
  const ALARMS: Alarm[] = Array.from({ length: 6 }, (_, index) => ({
    id: `value-${index}`,
    panelId: `panel-${index}`,
    level: 'warning',
    label: `Temperature ${index}`,
    value: '75 °C',
  }))
  const inView = (element: Element) => {
    const { left, right } = element.getBoundingClientRect()
    return left >= 0 && right <= window.innerWidth
  }
  const tabs = () =>
    within(screen.getByRole('navigation', { name: 'Pages' }))
      .getAllByRole('link')
      .map((tab) => tab.textContent)

  it.each(
    [1280, 1024, 820].flatMap((width) =>
      [1, 3, 5].flatMap((pages) => [0, 1, 6].map((alarms) => [width, pages, alarms] as const)),
    ),
  )('leave the tabs alone at %i px, with %i pages and %i alarms', async (width, count, alarms) => {
    await browserPage.viewport(width, 800)
    const pages = PAGES.slice(0, count)
    const last = pages[count - 1].name
    const header = (shown: number) => (
      <MetricsStoreProvider>
        <AppHeader
          pages={() => (
            <PageTabs pages={pages} activePageId={last} locked={false} onSelect={() => {}} />
          )}
          status={<AlarmList alarms={ALARMS.slice(0, shown)} onJump={() => {}} />}
          editing={false}
          controlsRef={(slot) => {
            if (slot && !slot.firstChild) slot.append(controlsOf(390))
          }}
        />
      </MetricsStoreProvider>
    )
    const { rerender } = render(header(0))
    await settled()
    const without = tabs()
    rerender(header(alarms))
    await settled()

    expect(tabs()).toEqual(without)
    const current = screen.getByRole('link', { current: 'page' })
    expect(current).toHaveTextContent(last)
    expect(current.scrollWidth).toBeLessThanOrEqual(current.clientWidth)
    const plates = screen
      .queryAllByRole('button')
      .filter((button) => /Temperature|alarms|more$/.test(button.textContent!))
    // The clock is last on the row, so nothing pushed it off the end.
    const clock = screen.getByRole('banner').lastElementChild!
    expect([current, ...plates, clock].filter((part) => !inView(part))).toEqual([])
    if (alarms > 0) expect(plates.length).toBeGreaterThan(0)
  })
})

/** The row measured, and drawn by what it measured. */
const settled = () =>
  act(async () => {
    for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame)
  })

/** As wide as the controls of a page are. */
function controlsOf(width: number): HTMLElement {
  const box = document.createElement('div')
  box.style.width = `${width}px`
  return box
}
