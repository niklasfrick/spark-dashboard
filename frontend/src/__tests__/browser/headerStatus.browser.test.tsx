import '@/index.css'
import { afterEach, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { render, screen, waitFor } from '@testing-library/react'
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

/** As wide as the controls of a page are. */
function controlsOf(width: number): HTMLElement {
  const box = document.createElement('div')
  box.style.width = `${width}px`
  return box
}
