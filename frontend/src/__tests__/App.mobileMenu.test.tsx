import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import { configurationResponse, serveConfiguration } from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'

// The header on a phone, through the application seam: what it shows, what the
// menu says about itself, and everything that closes it. How it is laid out, and
// that a closed menu is skipped by the tab key, is `mobileMenu.browser.test.tsx`.
substituteWebSocket()

/** A window whose width decides `max-width` queries, and can change. */
let windowWidth = 390
const widthListeners = new Set<() => void>()

function resizeTo(width: number) {
  windowWidth = width
  act(() => widthListeners.forEach((listener) => listener()))
}

function matchMedia(query: string): MediaQueryList {
  const limit = /max-width: (\d+)px/.exec(query)
  return {
    get matches() {
      return limit !== null && windowWidth <= Number(limit[1])
    },
    addEventListener: (_type: string, listener: () => void) => widthListeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => widthListeners.delete(listener),
  } as unknown as MediaQueryList
}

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
  windowWidth = 390
  vi.stubGlobal('matchMedia', matchMedia)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  widthListeners.clear()
  window.history.replaceState(null, '', '/')
})

describe('the mobile menu', () => {
  it('leaves only the title and the burger in the header while it is closed', async () => {
    await openApp()

    expect(within(header()).getByRole('heading')).toHaveTextContent('Spark Dashboard')
    expect(within(header()).getAllByRole('button')).toEqual([burger()])
    expect(within(header()).queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByText('Connected')).not.toBeVisible()
  })

  it('holds the pages, adding a page and the connection status', async () => {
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
    expect(within(menu).getByText('Connected')).toBeVisible()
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

  it('says on the burger that the connection is lost, and only then', async () => {
    await openApp()
    expect(burger()).toHaveAccessibleName('Open menu')

    act(() => socket().close())
    expect(burger()).toHaveAccessibleName(/^Open menu.*Reconnecting/)

    await userEvent.click(burger())
    expect(burger()).toHaveAccessibleName(/^Close menu.*Reconnecting/)
  })

  it('gives way to the full header when the window widens, and comes back closed', async () => {
    await openApp()
    await openMenu()

    resizeTo(1280)
    expect(screen.queryByRole('button', { name: /menu/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('menu-scrim')).not.toBeInTheDocument()
    expect(pageLink('Wall Display')).toBeVisible()
    expect(screen.getByText('Connected')).toBeVisible()

    resizeTo(390)
    expect(burger()).toHaveAttribute('aria-expanded', 'false')
  })
})
