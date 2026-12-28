import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import { configurationResponse, serveConfiguration } from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { stubWindowWidth } from '../test/windowWidth'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'

// The header on a phone, through the application seam: what it shows, what the
// menu says about itself, and everything that closes it. How it is laid out, and
// that a closed menu is skipped by the tab key, is `mobileMenu.browser.test.tsx`.
substituteWebSocket()

let viewport: ReturnType<typeof stubWindowWidth>

function page(id: string, name: string) {
  const panel = { id: 'only', type: 'memory', geometry: { x: 0, y: 0, w: 6, h: 3 } }
  return { id, name, panels: [panel] }
}

async function openApp() {
  const fetchMock = serveConfiguration({
    document: JSON.stringify({
      version: DASHBOARD_SCHEMA_VERSION,
      pages: [page('watch', 'Watch'), page('wall', 'Wall Display')],
    }),
  })
  window.history.replaceState(null, '', '/pages/watch')
  render(<App />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
  act(() => socket().onopen?.(new Event('open')))
}

const socket = () => MockWebSocket.instances[MockWebSocket.instances.length - 1]
const header = () => screen.getByRole('banner')
const burger = () => within(header()).getByRole('button', { name: /^(Open|Close) menu/ })
const pageLink = (name: string) => screen.getByRole('link', { name })
const newPageDialog = () => screen.queryByRole('dialog', { name: 'New page' })

async function openMenu() {
  await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))
}

function expectClosed() {
  expect(burger()).toHaveAttribute('aria-expanded', 'false')
  expect(burger()).toHaveAccessibleName(/^Open menu/)
  expect(screen.queryByRole('link', { name: 'Watch' })).not.toBeInTheDocument()
  expect(burger()).toHaveFocus()
}

function expectOpen() {
  expect(burger()).toHaveAttribute('aria-expanded', 'true')
  expect(burger()).toHaveAccessibleName(/^Close menu/)
  expect(pageLink('Watch')).toBeInTheDocument()
}

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
  viewport = stubWindowWidth(390)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('the mobile menu', () => {
  it('leaves only the burger, the name of the page and the status in the header while it is closed', async () => {
    await openApp()

    expect(within(header()).getByRole('heading')).toHaveTextContent('Watch')
    expect(within(header()).getAllByRole('button')).toEqual([
      burger(),
      screen.getByRole('button', { name: /^Status:/ }),
    ])
    expect(within(header()).queryByRole('link')).not.toBeInTheDocument()
  })

  it('holds the pages, adding a page and the controls of a wide header', async () => {
    await openApp()
    await openMenu()

    expectOpen()
    const menu = document.getElementById(burger().getAttribute('aria-controls')!)!
    expect(within(menu).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Watch',
      'Wall Display',
    ])
    expect(within(menu).getByRole('link', { current: 'page' })).toHaveTextContent('Watch')
    expect(within(menu).getByRole('button', { name: 'Add page' })).toBeVisible()
    for (const name of [/ theme$/, 'Page config', 'Edit layout']) {
      expect(within(menu).getByRole('button', { name })).toBeVisible()
    }
  })

  it.each([
    ['the burger', () => userEvent.click(burger())],
    ['Escape', () => userEvent.keyboard('{Escape}')],
    ['a tap outside', () => userEvent.click(screen.getByTestId('menu-scrim'))],
    ['choosing the page in view', () => userEvent.click(pageLink('Watch'))],
  ])('closes on %s and gives the burger focus', async (_what, close) => {
    await openApp()
    await openMenu()
    await close()

    expectClosed()
  })

  it('closes on choosing another page, and shows it', async () => {
    await openApp()
    await openMenu()
    await userEvent.click(pageLink('Wall Display'))

    expect(window.location.pathname).toMatch(/^\/pages\/wall/)
    expectClosed()
  })

  it('stays open while the New page dialog is used, and closes on the new page', async () => {
    await openApp()
    await openMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Add page' }))
    await userEvent.click(within(newPageDialog()!).getByRole('radio', { name: 'Empty page' }))
    await userEvent.type(within(newPageDialog()!).getByLabelText('Name'), 'Night')

    expectOpen()
    await userEvent.click(within(newPageDialog()!).getByRole('button', { name: 'Create page' }))

    await waitFor(() => expect(window.location.pathname).toMatch(/^\/pages\/night/))
    expect(newPageDialog()).not.toBeInTheDocument()
    expectClosed()
  })

  it('closes the dialog and the menu together on one tap outside both', async () => {
    await openApp()
    await openMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Add page' }))
    await userEvent.click(screen.getByTestId('menu-scrim'))

    expect(newPageDialog()).not.toBeInTheDocument()
    expectClosed()
  })

  it('takes one Escape for the dialog and another for the menu', async () => {
    await openApp()
    await openMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Add page' }))

    await userEvent.keyboard('{Escape}')
    expect(newPageDialog()).not.toBeInTheDocument()
    expectOpen()

    await userEvent.keyboard('{Escape}')
    expectClosed()
  })

  it('says that the connection is lost whether it is open or not, and only then', async () => {
    await openApp()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    act(() => socket().close())
    expect(screen.getByRole('alert')).toHaveTextContent('Connection lost.')

    await openMenu()
    expect(screen.getByRole('alert')).toBeVisible()
  })

  it('closes on Edit layout, which turns the header into the edit bar', async () => {
    await openApp()
    await openMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))

    expect(within(header()).getByRole('button', { name: 'Save layout' })).toBeVisible()
    expect(screen.queryByTestId('menu-scrim')).not.toBeInTheDocument()
    expect(document.querySelector('main')).not.toHaveAttribute('inert')
  })

  it('gives way to the full header when the window widens, and comes back closed', async () => {
    await openApp()
    await openMenu()

    viewport.resize(1280)
    expect(screen.queryByRole('button', { name: /menu/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('menu-scrim')).not.toBeInTheDocument()
    expect(pageLink('Wall Display')).toBeVisible()

    viewport.resize(390)
    expect(burger()).toHaveAttribute('aria-expanded', 'false')
  })
})
