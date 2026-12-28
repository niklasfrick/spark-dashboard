import '@/index.css'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { page as browserPage, userEvent } from 'vitest/browser'
import { render, screen } from '@testing-library/react'
import { AppHeader } from '@/components/AppHeader'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { PageBar } from '@/components/pages/PageBar'
import { DASHBOARD_SCHEMA_VERSION } from '@/lib/dashboard/schema'

// What the mobile menu needs a real engine for: the size of its button, the tab
// order that `inert` gives it and the page behind it, and the New page dialog landing
// on screen and on top. The rest is `App.mobileMenu.test.tsx`.

let restoreViewport = { width: 0, height: 0 }

beforeAll(async () => {
  restoreViewport = { width: window.innerWidth, height: window.innerHeight }
  await browserPage.viewport(320, 568)
})

afterAll(async () => {
  await browserPage.viewport(restoreViewport.width, restoreViewport.height)
})

function renderHeader() {
  const document = {
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [
      { id: 'watch', name: 'Watch', panels: [] },
      { id: 'wall', name: 'Wall Display', panels: [] },
    ],
  }
  render(
    <MetricsStoreProvider>
      <AppHeader
        status={null}
        statusDot={null}
        editing={false}
        controlsRef={null}
        pages={(closeMenu) => (
          <PageBar
            document={document}
            activePageId="watch"
            readOnly={false}
            actions={{ busy: false, create: async () => false }}
            closeMenu={closeMenu}
          />
        )}
      />
      <main>
        <button type="button">Below the header</button>
      </main>
    </MetricsStoreProvider>,
  )
}

const burger = () => screen.getByRole('button', { name: /menu$/ })

it('has a thumb-sized burger, and nothing to tab to behind it until it opens', async () => {
  renderHeader()

  const box = burger().getBoundingClientRect()
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(box.right).toBeLessThanOrEqual(window.innerWidth)

  burger().focus()
  await userEvent.tab()
  expect(screen.getByRole('button', { name: 'Below the header' })).toHaveFocus()

  await userEvent.click(burger())
  await userEvent.tab()
  expect(screen.getByRole('link', { name: 'Watch' })).toHaveFocus()
})

it('keeps the tab key off the page behind the open menu and its dialog', async () => {
  renderHeader()
  const page = screen.getByRole('main')
  await userEvent.click(burger())
  const addPage = screen.getByRole('button', { name: 'Add page' })

  addPage.focus()
  await userEvent.tab()
  expect(page).not.toContainElement(document.activeElement as HTMLElement)

  await userEvent.click(addPage)
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus()
  await userEvent.tab({ shift: true })
  expect(page).not.toContainElement(document.activeElement as HTMLElement)

  await userEvent.keyboard('{Escape}{Escape}')
  expect(burger()).toHaveFocus()
  await userEvent.tab()
  expect(screen.getByRole('button', { name: 'Below the header' })).toHaveFocus()
})

it('opens the New page dialog on screen, on top of the menu, and usable', async () => {
  renderHeader()
  await userEvent.click(burger())
  await userEvent.click(screen.getByRole('button', { name: 'Add page' }))

  const box = screen.getByRole('dialog', { name: 'New page' }).getBoundingClientRect()
  expect(box.left).toBeGreaterThanOrEqual(0)
  expect(box.top).toBeGreaterThanOrEqual(0)
  expect(box.right).toBeLessThanOrEqual(window.innerWidth)
  expect(box.bottom).toBeLessThanOrEqual(window.innerHeight)

  // A real click, which fails on anything lying over its target.
  const empty = screen.getByRole('radio', { name: 'Empty page' })
  await userEvent.click(empty)
  expect(empty).toBeChecked()
  expect(burger()).toHaveAttribute('aria-expanded', 'true')
})
