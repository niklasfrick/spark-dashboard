import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import {
  configurationResets,
  configurationResponse,
  configurationWrites,
  serveConfiguration,
  type FetchMock,
} from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { DASHBOARD_SCHEMA_VERSION, type DashboardPage } from '../lib/dashboard/schema'
import { STANDARD_LAYOUT } from '../lib/dashboard/startingLayouts'

// Multiple pages through the application seam (#85): real routing and history,
// real configuration loading, saving and resetting over the fetch stub, and the
// shared jsdom grid substitute standing in for the layout engine. Every
// assertion is what an operator sees — a tab, an address bar, a page that came
// back after a reload — rather than how the document is shaped on the way there.
//
// jsdom measures every box as 0×0, so the tab strip here always has room for
// every tab. What happens when it does not is `pageTabs.browser.test.tsx`.
substituteWebSocket()

/** One panel, so a page is told apart by what is on it rather than by its name alone. */
function pageOf(id: string, name: string, panelType: string): Record<string, unknown> {
  return {
    id,
    name,
    panels: [{ id: 'only', type: panelType, geometry: { x: 0, y: 0, w: 6, h: 3 } }],
  }
}

function storedDocument(...pages: Array<Record<string, unknown>>): string {
  return JSON.stringify({ version: DASHBOARD_SCHEMA_VERSION, pages })
}

/** The two-page configuration most of these specs start from. */
function twoPages(): string {
  return storedDocument(
    pageOf('watch', 'Watch', 'cpu-utilization'),
    pageOf('wall', 'Wall Display', 'memory'),
  )
}

async function openPage(fetchMock: FetchMock, pathname = '/pages/watch') {
  window.history.replaceState(null, '', pathname)
  render(<App />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
}

const tabs = () => screen.getByRole('navigation', { name: 'Pages' })
const tabNames = () =>
  within(tabs())
    .getAllByRole('link')
    .map((tab) => tab.textContent)

const addPageButton = () => screen.getByRole('button', { name: 'Add page' })
const dialog = () => screen.getByRole('dialog', { name: 'New page' })
const nameField = () => within(dialog()).getByLabelText('Name')
const choiceNames = () =>
  within(dialog())
    .getAllByRole('radio')
    .map((choice) => choice.closest('label')?.textContent)

async function openNewPage() {
  await userEvent.click(addPageButton())
}

async function createPage() {
  await userEvent.click(within(dialog()).getByRole('button', { name: 'Create page' }))
}

const config = () => screen.getByRole('region', { name: 'Page configuration' })

async function openConfig() {
  await userEvent.click(screen.getByRole('button', { name: 'Page config' }))
}

async function renameTo(name: string) {
  await userEvent.clear(within(config()).getByLabelText('Page name'))
  await userEvent.type(within(config()).getByLabelText('Page name'), name)
  await userEvent.click(within(config()).getByRole('button', { name: 'Rename' }))
}

/** The pages of the single write the spec expects, as the server stored them. */
function savedPages(fetchMock: FetchMock): DashboardPage[] {
  const writes = configurationWrites(fetchMock)
  expect(writes).toHaveLength(1)
  return JSON.parse(writes[0]).pages
}

/** Re-opens the application against exactly what the server is now holding. */
async function reload(fetchMock: FetchMock, pathname: string): Promise<FetchMock> {
  cleanup()
  gridSubstitute.reset()
  // The same stub keeps serving: it holds what was written, which is the only
  // way a reload can be said to have restored anything.
  await openPage(fetchMock, pathname)
  return fetchMock
}

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
})

afterEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('the page tabs', () => {
  it('names every page in the configuration', async () => {
    await openPage(serveConfiguration({ document: twoPages() }))

    expect(tabNames()).toEqual(['Watch', 'Wall Display'])
  })

  it('marks the page the URL names as the one being viewed', async () => {
    await openPage(serveConfiguration({ document: twoPages() }), '/pages/wall')

    expect(within(tabs()).getByRole('link', { current: 'page' })).toHaveTextContent('Wall Display')
  })

  it('switches page in one click, without reloading the document', async () => {
    await openPage(serveConfiguration({ document: twoPages() }))
    expect(screen.getByRole('region', { name: 'CPU' })).toBeInTheDocument()

    await userEvent.click(within(tabs()).getByRole('link', { name: 'Wall Display' }))

    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'CPU' })).not.toBeInTheDocument()
  })

  it('puts the page it switched to in the address bar, so a reload stays there', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await userEvent.click(within(tabs()).getByRole('link', { name: 'Wall Display' }))
    expect(window.location.pathname).toBe('/pages/wall/wall-display')

    await reload(fetchMock, window.location.pathname)
    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument()
  })

  it('leaves the tab a real link, so a kiosk URL can be copied out of it', async () => {
    await openPage(serveConfiguration({ document: twoPages() }))

    expect(within(tabs()).getByRole('link', { name: 'Wall Display' })).toHaveAttribute(
      'href',
      '/pages/wall/wall-display',
    )
  })

  it('comes back to the previous page on the browser’s back button', async () => {
    await openPage(serveConfiguration({ document: twoPages() }))
    await userEvent.click(within(tabs()).getByRole('link', { name: 'Wall Display' }))

    act(() => window.history.back())
    await waitFor(() => expect(screen.getByRole('region', { name: 'CPU' })).toBeInTheDocument())
  })

  it('marks the first page as the one being viewed at the root', async () => {
    // The root has no page id in it, so the strip has to take the tab from the
    // page that resolved — otherwise an operator who has not navigated anywhere
    // yet sees a row of tabs with none of them selected.
    await openPage(serveConfiguration({ document: twoPages() }), '/')

    expect(within(tabs()).getByRole('link', { name: 'Watch' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(within(tabs()).getByRole('link', { name: 'Wall Display' })).not.toHaveAttribute(
      'aria-current',
    )
  })
})

describe('the root', () => {
  const currentTab = () => within(tabs()).getByRole('link', { current: 'page' })

  it('returns to the page this browser opened last, and keeps the address bar at the root', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock, '/')
    await userEvent.click(within(tabs()).getByRole('link', { name: 'Wall Display' }))

    await reload(fetchMock, '/')

    expect(currentTab()).toHaveTextContent('Wall Display')
    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/')
  })

  it('falls back to the first page when the remembered one was deleted', async () => {
    window.localStorage.setItem('spark-dashboard:last-page', 'deleted')

    await openPage(serveConfiguration({ document: twoPages() }), '/')

    expect(currentTab()).toHaveTextContent('Watch')
    expect(screen.queryByText('No page at this address')).not.toBeInTheDocument()
  })

  it('never overrides a page URL, which is what a kiosk is pointed at', async () => {
    window.localStorage.setItem('spark-dashboard:last-page', 'wall')

    await openPage(serveConfiguration({ document: twoPages() }), '/pages/watch')

    expect(currentTab()).toHaveTextContent('Watch')
    expect(screen.getByRole('region', { name: 'CPU' })).toBeInTheDocument()
  })

  it('stores nothing for a browser that has only been at the root, so it follows the first page', async () => {
    await openPage(serveConfiguration({ document: twoPages() }), '/')

    expect(currentTab()).toHaveTextContent('Watch')
    expect(window.localStorage.getItem('spark-dashboard:last-page')).toBeNull()
  })

  it('shows the first page when browser storage is unavailable', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })

    await openPage(serveConfiguration({ document: twoPages() }), '/')

    expect(currentTab()).toHaveTextContent('Watch')
  })
})

describe('adding a page', () => {
  /** Every panel title of the Standard layout, in its reading order. */
  const standardTitles = [
    'Engine',
    'Prefill Throughput',
    'Decode Throughput',
    'Latency',
    'SLO Goodput',
    'Requests',
    'Cache',
    'Speculative Decoding',
    'GPU Utilization',
    'GPU Temp',
    'GPU Power',
    'GPU Clock',
    'CPU',
    'CPU Cores',
    'Memory',
    'Disk I/O',
    'Network',
  ]

  it('opens from the "+" with the name field focused and the Standard layout chosen', async () => {
    await openPage(serveConfiguration({ document: twoPages() }))

    expect(addPageButton()).toHaveAttribute('aria-haspopup', 'dialog')
    expect(addPageButton()).toHaveAttribute('aria-expanded', 'false')
    await openNewPage()

    expect(addPageButton()).toHaveAttribute('aria-expanded', 'true')
    expect(nameField()).toHaveFocus()
    // The placeholder is the name the page gets when none is typed.
    expect(nameField()).toHaveAttribute('placeholder', 'Standard')
    expect(choiceNames()).toEqual(['Standard layout', 'Empty page'])
    expect(within(dialog()).getByRole('radio', { name: 'Standard layout' })).toBeChecked()
  })

  it('makes a Standard page on Enter alone, and lands the operator on it', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openNewPage()
    await userEvent.keyboard('{Enter}')

    await waitFor(() => expect(window.location.pathname).toBe('/pages/standard'))
    expect(tabNames()).toEqual(['Watch', 'Wall Display', 'Standard'])
    expect(savedPages(fetchMock)[2]).toEqual({
      id: 'standard',
      name: 'Standard',
      panels: STANDARD_LAYOUT.panels(),
    })
    for (const title of standardTitles) {
      expect(within(screen.getByRole('main')).getByRole('region', { name: title })).toBeVisible()
    }
    // The dialog is done, and focus goes back to where it came from.
    expect(screen.queryByRole('dialog', { name: 'New page' })).not.toBeInTheDocument()
    expect(addPageButton()).toHaveFocus()
  })

  it('gives a typed name to the tab and to the address, for life', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openNewPage()
    await userEvent.type(nameField(), 'Training{Enter}')

    await waitFor(() => expect(window.location.pathname).toBe('/pages/training'))
    expect(tabNames()).toEqual(['Watch', 'Wall Display', 'Training'])
    expect(savedPages(fetchMock)[2]).toEqual({
      id: 'training',
      name: 'Training',
      panels: STANDARD_LAYOUT.panels(),
    })
  })

  it('makes an empty page when Empty page is chosen', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openNewPage()
    await userEvent.click(within(dialog()).getByRole('radio', { name: 'Empty page' }))
    expect(nameField()).toHaveAttribute('placeholder', 'Page 3')
    await createPage()

    await waitFor(() => expect(window.location.pathname).toBe('/pages/page-3'))
    expect(savedPages(fetchMock).map((page) => page.name)).toEqual([
      'Watch',
      'Wall Display',
      'Page 3',
    ])
    // No panels: the operator adds what they came for rather than deleting a
    // layout they did not ask for.
    expect(within(screen.getByRole('main')).queryAllByRole('region')).toEqual([])
  })

  it('keeps an unnamed page’s address when it is named later from its page config', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openNewPage()
    await userEvent.click(within(dialog()).getByRole('radio', { name: 'Empty page' }))
    await createPage()
    await waitFor(() => expect(window.location.pathname).toBe('/pages/page-3'))

    await openConfig()
    expect(within(config()).getByLabelText('Page name')).toHaveValue('Page 3')
    await renameTo('Training View')

    await waitFor(() => expect(tabNames()).toEqual(['Watch', 'Wall Display', 'Training View']))
    // The id was fixed at creation, so naming it afterwards left the URL alone.
    expect(window.location.pathname).toBe('/pages/page-3/training-view')
  })

  it('leaves every page that was already there exactly as it was', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openNewPage()
    await createPage()
    await waitFor(() => expect(window.location.pathname).toBe('/pages/standard'))

    const [watch, wall] = savedPages(fetchMock)
    expect(watch).toMatchObject(pageOf('watch', 'Watch', 'cpu-utilization'))
    expect(wall).toMatchObject(pageOf('wall', 'Wall Display', 'memory'))
  })

  it('numbers a second one, rather than making two “Standard” tabs', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument(pageOf('standard', 'Standard', 'cpu-utilization')),
    })
    await openPage(fetchMock, '/pages/standard')

    await openNewPage()
    expect(nameField()).toHaveAttribute('placeholder', 'Standard 2')
    await createPage()

    await waitFor(() => expect(window.location.pathname).toBe('/pages/standard-2'))
    expect(tabNames()).toEqual(['Standard', 'Standard 2'])
  })

  it('keeps pages stored as “Legacy” as they were', async () => {
    // Pages made when this layout was called Legacy keep that name, id and URL:
    // the document stores no reference back to the layout, so the rename is
    // only a label and needs no migration.
    const fetchMock = serveConfiguration({
      document: storedDocument(pageOf('legacy', 'Legacy', 'cpu-utilization')),
    })
    await openPage(fetchMock, '/pages/legacy')

    expect(tabNames()).toEqual(['Legacy'])
    expect(screen.getByRole('region', { name: 'CPU' })).toBeInTheDocument()
  })

  it('survives a reload, which is the only reason to store it at all', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openNewPage()
    await createPage()
    await waitFor(() => expect(window.location.pathname).toBe('/pages/standard'))

    await reload(fetchMock, '/pages/standard')
    expect(tabNames()).toEqual(['Watch', 'Wall Display', 'Standard'])
    expect(screen.getByRole('region', { name: 'CPU Cores' })).toBeInTheDocument()
  })

  it('stays open, with the name, when the server refuses the write', async () => {
    const fetchMock = serveConfiguration({ document: twoPages(), putStatus: 500 })
    await openPage(fetchMock)

    await openNewPage()
    await userEvent.type(nameField(), 'Training{Enter}')

    await waitFor(() =>
      expect(screen.getByText('Saving the dashboard configuration failed.')).toBeInTheDocument(),
    )
    // Not on a page the server has never heard of, and nothing to type again.
    expect(window.location.pathname).toBe('/pages/watch')
    expect(tabNames()).toEqual(['Watch', 'Wall Display'])
    expect(nameField()).toHaveValue('Training')
  })

  it('closes on Escape, writes nothing, and gives focus back to the "+"', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openNewPage()
    await userEvent.type(nameField(), 'Training')
    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('dialog', { name: 'New page' })).not.toBeInTheDocument()
    expect(addPageButton()).toHaveFocus()
    expect(configurationWrites(fetchMock)).toEqual([])
    expect(window.location.pathname).toBe('/pages/watch')
  })
})

describe('renaming a page', () => {
  it('renames the tab from the page config and keeps the panels where they were', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openConfig()
    await renameTo('Training View')

    await waitFor(() => expect(tabNames()).toEqual(['Training View', 'Wall Display']))
    expect(screen.getByRole('region', { name: 'CPU' })).toBeInTheDocument()
    expect(savedPages(fetchMock)[0]).toMatchObject({ id: 'watch', name: 'Training View' })
    // The write landed, so the popover's job is done.
    expect(screen.queryByRole('region', { name: 'Page configuration' })).not.toBeInTheDocument()
  })

  it('keeps the page’s URL working, which is what a kiosk display is pointed at', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    // The kiosk was configured with the slug the page had before the rename.
    await openPage(fetchMock, '/pages/watch/watch')

    await openConfig()
    await renameTo('Training View')
    await waitFor(() => expect(tabNames()).toEqual(['Training View', 'Wall Display']))

    // The address bar reads as the page does now…
    expect(window.location.pathname).toBe('/pages/watch/training-view')
    // …and the kiosk's stale URL still lands on the same page.
    await reload(fetchMock, '/pages/watch/watch')
    expect(screen.getByRole('region', { name: 'CPU' })).toBeInTheDocument()
    expect(within(tabs()).getByRole('link', { current: 'page' })).toHaveTextContent('Training View')
  })

  it('does not offer to rename a page to nothing', async () => {
    await openPage(serveConfiguration({ document: twoPages() }))

    await openConfig()
    await userEvent.clear(within(config()).getByLabelText('Page name'))

    expect(within(config()).getByRole('button', { name: 'Rename' })).toBeDisabled()
  })

  it('keeps the name, the address and the popover when the server refuses the write', async () => {
    const fetchMock = serveConfiguration({ document: twoPages(), putStatus: 500 })
    await openPage(fetchMock)

    await openConfig()
    await renameTo('Training View')

    await waitFor(() =>
      expect(screen.getByText('Saving the dashboard configuration failed.')).toBeInTheDocument(),
    )
    expect(tabNames()).toEqual(['Watch', 'Wall Display'])
    expect(window.location.pathname).toBe('/pages/watch')
    expect(within(config()).getByLabelText('Page name')).toHaveValue('Training View')
  })
})

describe('deleting a page', () => {
  const confirmDelete = () => within(config()).getByRole('group', { name: 'Confirm delete' })

  it('asks first, naming the page and what goes with it, and writes nothing yet', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock, '/pages/wall')

    await openConfig()
    await userEvent.click(screen.getByRole('button', { name: 'Delete “Wall Display”' }))

    expect(confirmDelete()).toHaveTextContent(
      'Delete “Wall Display” and its 1 panel? This cannot be undone.',
    )
    expect(within(confirmDelete()).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(configurationWrites(fetchMock)).toEqual([])
    expect(window.location.pathname).toBe('/pages/wall')
  })

  it('keeps the page and the address when the operator backs out', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock, '/pages/wall')

    await openConfig()
    await userEvent.click(screen.getByRole('button', { name: 'Delete “Wall Display”' }))
    await userEvent.click(within(confirmDelete()).getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('button', { name: 'Delete “Wall Display”' })).toHaveFocus()
    expect(tabNames()).toEqual(['Watch', 'Wall Display'])
    expect(window.location.pathname).toBe('/pages/wall')
    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it('removes the page once confirmed and lands on its neighbour', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock, '/pages/wall')

    await openConfig()
    await userEvent.click(screen.getByRole('button', { name: 'Delete “Wall Display”' }))
    await userEvent.click(within(confirmDelete()).getByRole('button', { name: 'Delete page' }))

    await waitFor(() => expect(window.location.pathname).toBe('/pages/watch'))
    expect(tabNames()).toEqual(['Watch'])
    expect(savedPages(fetchMock).map((page) => page.id)).toEqual(['watch'])
  })

  it('stays where it is when the server refuses the write', async () => {
    const fetchMock = serveConfiguration({ document: twoPages(), putStatus: 500 })
    await openPage(fetchMock, '/pages/wall')

    await openConfig()
    await userEvent.click(screen.getByRole('button', { name: 'Delete “Wall Display”' }))
    await userEvent.click(within(confirmDelete()).getByRole('button', { name: 'Delete page' }))

    await waitFor(() =>
      expect(screen.getByText('Saving the dashboard configuration failed.')).toBeInTheDocument(),
    )
    expect(window.location.pathname).toBe('/pages/wall')
    expect(tabNames()).toEqual(['Watch', 'Wall Display'])
  })

  it('never takes the last page, which would leave nothing to show', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument(pageOf('watch', 'Watch', 'cpu-utilization')),
    })
    await openPage(fetchMock)
    await openConfig()

    expect(screen.getByRole('button', { name: 'Delete “Watch”' })).toBeDisabled()
    expect(screen.getByText('The dashboard always has at least one page.')).toBeInTheDocument()
    expect(configurationWrites(fetchMock)).toEqual([])
  })
})

describe('moving a page', () => {
  function threePages(): string {
    return storedDocument(
      pageOf('watch', 'Watch', 'cpu-utilization'),
      pageOf('wall', 'Wall Display', 'memory'),
      pageOf('gpu', 'GPU', 'gpu-utilization'),
    )
  }

  const moveLeft = () => within(config()).getByRole('button', { name: 'Move left' })
  const moveRight = () => within(config()).getByRole('button', { name: 'Move right' })

  it('moves the page one tab right and stores the new order', async () => {
    const fetchMock = serveConfiguration({ document: threePages() })
    await openPage(fetchMock)

    await openConfig()
    await userEvent.click(moveRight())

    await waitFor(() => expect(tabNames()).toEqual(['Wall Display', 'Watch', 'GPU']))
    expect(savedPages(fetchMock).map((page) => page.id)).toEqual(['wall', 'watch', 'gpu'])
  })

  it('moves the page one tab left and stores the new order', async () => {
    const fetchMock = serveConfiguration({ document: threePages() })
    await openPage(fetchMock, '/pages/gpu')

    await openConfig()
    await userEvent.click(moveLeft())

    await waitFor(() => expect(tabNames()).toEqual(['Watch', 'GPU', 'Wall Display']))
    expect(savedPages(fetchMock).map((page) => page.id)).toEqual(['watch', 'gpu', 'wall'])
  })

  it('keeps the address, the page in view and the popover, so it can move again', async () => {
    const fetchMock = serveConfiguration({ document: threePages() })
    await openPage(fetchMock)

    await openConfig()
    await userEvent.click(moveRight())
    await waitFor(() => expect(tabNames()).toEqual(['Wall Display', 'Watch', 'GPU']))

    expect(window.location.pathname).toBe('/pages/watch')
    expect(within(tabs()).getByRole('link', { current: 'page' })).toHaveTextContent('Watch')
    expect(screen.getByRole('region', { name: 'CPU' })).toBeInTheDocument()
    expect(within(config()).getByRole('status')).toHaveTextContent('Tab 2 of 3.')

    await userEvent.click(moveRight())
    await waitFor(() => expect(tabNames()).toEqual(['Wall Display', 'GPU', 'Watch']))
  })

  it('withholds each move at its end of the strip and writes nothing', async () => {
    const fetchMock = serveConfiguration({ document: threePages() })
    await openPage(fetchMock)

    await openConfig()
    expect(moveLeft()).toHaveAttribute('aria-disabled', 'true')
    expect(moveRight()).toHaveAttribute('aria-disabled', 'false')
    await userEvent.click(moveLeft())

    expect(configurationWrites(fetchMock)).toEqual([])
    expect(tabNames()).toEqual(['Watch', 'Wall Display', 'GPU'])

    cleanup()
    await openPage(fetchMock, '/pages/gpu')
    await openConfig()
    expect(moveRight()).toHaveAttribute('aria-disabled', 'true')
    expect(moveLeft()).toHaveAttribute('aria-disabled', 'false')
  })

  it('keeps keyboard focus on the button through the move, even when it reaches the end', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openConfig()
    moveRight().focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(tabNames()).toEqual(['Wall Display', 'Watch']))

    expect(moveRight()).toHaveFocus()
    expect(moveRight()).toHaveAttribute('aria-disabled', 'true')
  })

  it('leaves the order alone when the server refuses the write', async () => {
    const fetchMock = serveConfiguration({ document: threePages(), putStatus: 500 })
    await openPage(fetchMock)

    await openConfig()
    await userEvent.click(moveRight())

    await waitFor(() =>
      expect(screen.getByText('Saving the dashboard configuration failed.')).toBeInTheDocument(),
    )
    expect(tabNames()).toEqual(['Watch', 'Wall Display', 'GPU'])
    expect(window.location.pathname).toBe('/pages/watch')
    expect(within(config()).getByRole('status')).toHaveTextContent('Tab 1 of 3.')
  })

  it('makes the moved page what the root shows a browser that remembers no page', async () => {
    const fetchMock = serveConfiguration({ document: threePages() })
    await openPage(fetchMock, '/pages/wall')

    await openConfig()
    await userEvent.click(moveLeft())
    await waitFor(() => expect(tabNames()).toEqual(['Wall Display', 'Watch', 'GPU']))

    window.localStorage.removeItem('spark-dashboard:last-page')
    await reload(fetchMock, '/')
    expect(within(tabs()).getByRole('link', { current: 'page' })).toHaveTextContent('Wall Display')
    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument()
  })
})

describe('resetting the dashboard', () => {
  it('asks before it takes every page', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openConfig()
    await userEvent.click(within(config()).getByRole('button', { name: 'Reset dashboard' }))

    expect(within(config()).getByRole('group', { name: 'Confirm reset' })).toHaveTextContent(
      /cannot be undone/i,
    )
    expect(configurationResets(fetchMock)).toBe(0)
  })

  it('removes the stored document and comes back on the default preset', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openConfig()
    await userEvent.click(within(config()).getByRole('button', { name: 'Reset dashboard' }))
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Confirm reset' })).getByRole('button', {
        name: 'Reset dashboard',
      }),
    )

    await waitFor(() => expect(window.location.pathname).toBe('/pages/overview'))
    expect(configurationResets(fetchMock)).toBe(1)
    expect(tabNames()).toEqual(['Overview'])
    // The preset, not an empty dashboard: a reset is a working dashboard back.
    expect(screen.getByRole('region', { name: 'GPU Utilization' })).toBeInTheDocument()

    // And it is a reset, not a write: the server is holding nothing again.
    await reload(fetchMock, '/pages/overview')
    expect(tabNames()).toEqual(['Overview'])
  })

  it('takes nothing when the operator backs out', async () => {
    const fetchMock = serveConfiguration({ document: twoPages() })
    await openPage(fetchMock)

    await openConfig()
    await userEvent.click(within(config()).getByRole('button', { name: 'Reset dashboard' }))
    await userEvent.click(within(config()).getByRole('button', { name: 'Cancel' }))

    expect(configurationResets(fetchMock)).toBe(0)
    expect(tabNames()).toEqual(['Watch', 'Wall Display'])
  })

  it('says so when the removal failed, and leaves the pages alone', async () => {
    const fetchMock = serveConfiguration({ document: twoPages(), deleteStatus: 500 })
    await openPage(fetchMock)

    await openConfig()
    await userEvent.click(within(config()).getByRole('button', { name: 'Reset dashboard' }))
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Confirm reset' })).getByRole('button', {
        name: 'Reset dashboard',
      }),
    )

    await waitFor(() =>
      expect(screen.getByText('Resetting the dashboard configuration failed.')).toBeInTheDocument(),
    )
    expect(tabNames()).toEqual(['Watch', 'Wall Display'])
  })
})

describe('a dashboard that cannot be written', () => {
  it('withholds adding a page and says why', async () => {
    await openPage(serveConfiguration({ document: twoPages(), readOnly: true }))
    await openNewPage()

    expect(
      within(dialog()).getByText('This dashboard is read-only, so pages cannot be added.'),
    ).toBeInTheDocument()
    expect(nameField()).toBeDisabled()
    expect(within(dialog()).getByRole('radio', { name: 'Standard layout' })).toBeDisabled()
    expect(within(dialog()).getByRole('radio', { name: 'Empty page' })).toBeDisabled()
    expect(within(dialog()).getByRole('button', { name: 'Create page' })).toBeDisabled()
  })

  it('withholds every edit of the page in view and says why', async () => {
    await openPage(serveConfiguration({ document: twoPages(), readOnly: true }))
    await openConfig()

    expect(
      within(config()).getByText('This dashboard is read-only, so the page cannot be reconfigured.'),
    ).toBeInTheDocument()
    expect(within(config()).getByLabelText('Page name')).toBeDisabled()
    expect(within(config()).getByRole('button', { name: 'Rename' })).toBeDisabled()
    expect(within(config()).getByRole('button', { name: 'Delete “Watch”' })).toBeDisabled()
    expect(within(config()).getByRole('button', { name: 'Reset dashboard' })).toBeDisabled()
  })

  it('still switches pages, because reading them was never a write', async () => {
    await openPage(serveConfiguration({ document: twoPages(), readOnly: true }))

    await userEvent.click(within(tabs()).getByRole('link', { name: 'Wall Display' }))

    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument()
  })
})

describe('a layout being edited', () => {
  it('holds the page list still, so unsaved work cannot be navigated away from', async () => {
    await openPage(serveConfiguration({ document: twoPages() }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))

    await userEvent.click(within(tabs()).getByRole('link', { name: 'Wall Display' }))

    expect(screen.getByRole('region', { name: 'CPU' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/pages/watch')

    await openNewPage()
    expect(
      within(dialog()).getByText('Save or discard your layout changes to add a page.'),
    ).toBeInTheDocument()
    expect(within(dialog()).getByRole('button', { name: 'Create page' })).toBeDisabled()
    // Renaming and deleting live in the page config, which a session withholds.
    expect(screen.queryByRole('button', { name: 'Page config' })).not.toBeInTheDocument()
  })

  it('gives the page list back the moment the edit is discarded', async () => {
    await openPage(serveConfiguration({ document: twoPages() }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))

    await userEvent.click(within(tabs()).getByRole('link', { name: 'Wall Display' }))

    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument()
  })
})

describe('an address with no page', () => {
  it('still offers a new page, since adding one needs no page to act on', async () => {
    await openPage(serveConfiguration({ document: twoPages() }), '/pages/deleted')

    expect(screen.getByText('No page at this address')).toBeInTheDocument()
    await openNewPage()
    expect(within(dialog()).getByRole('button', { name: 'Create page' })).toBeEnabled()
  })
})
