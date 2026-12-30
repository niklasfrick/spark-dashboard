import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { configurationRequests, serveConfiguration, serveNothing } from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { ALIAS, OTHER_ALIAS, publicEngine, publicSnapshot } from '../test/publicFeed'
import { renderSite } from '../test/renderSite'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { stubWindowWidth } from '../test/windowWidth'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'

// The operator's editor of the public dashboard, through the application seam.
// It stands on the private address beside the private dashboard, so most of what
// is asserted here is that neither is taken for the other or touches the other.
substituteWebSocket()

function pageOf(id: string, name: string, ...types: string[]) {
  const panels = types.map((type, index) => ({
    id: type,
    type,
    geometry: { x: index * 3, y: 0, w: 3, h: 3 },
  }))
  return { id, name, panels }
}

function stored(...pages: unknown[]): string {
  return JSON.stringify({ version: DASHBOARD_SCHEMA_VERSION, pages })
}

const PUBLIC = stored(
  pageOf('show', 'Show', 'gpu-temperature', 'engine-latency'),
  pageOf('wall', 'Wall Display', 'memory'),
)
const PRIVATE = stored(pageOf('watch', 'Watch', 'cpu-cores'), pageOf('wall', 'Mine', 'disk-io'))

const serve = (options: Parameters<typeof serveConfiguration>[0] = {}) =>
  serveConfiguration({ document: PRIVATE, publicDocument: PUBLIC, publicPort: 4000, ...options })

const open = (fetchMock = serve(), pathname = '/public') =>
  renderSite('private', pathname, fetchMock)

function receive(engines = [publicEngine(), publicEngine(OTHER_ALIAS)]) {
  act(() => {
    const [socket] = MockWebSocket.instances
    socket.connect()
    socket.receive(JSON.stringify(publicSnapshot(engines)))
  })
}

const press = async (name: string | RegExp) =>
  userEvent.click(screen.getByRole('button', { name }))

const header = () => screen.getByRole('banner')
const pageConfig = () => screen.getByRole('dialog', { name: 'Page configuration' })
/** Whether a click is left to the browser, so that the page and all it has kept
 *  of a feed start over. */
function loadsAPage(link: HTMLElement): boolean {
  let left = false
  const listen = (event: Event) => {
    left = !event.defaultPrevented
    event.preventDefault()
  }
  window.addEventListener('click', listen, { once: true })
  fireEvent.click(link)
  return left
}

const tabNames = () =>
  within(screen.getByRole('navigation', { name: 'Pages' }))
    .getAllByRole('link')
    .map((tab) => tab.textContent)

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('the editor of the public dashboard', () => {
  it('shows and feeds the public one, and never asks for the private one', async () => {
    const fetchMock = serve()
    await open(fetchMock)

    expect(tabNames()).toEqual(['Show', 'Wall Display'])
    expect(configurationRequests(fetchMock)).toEqual(['GET /api/public-dashboard'])
    expect(MockWebSocket.instances.map(({ url }) => new URL(url).pathname)).toEqual(['/ws/public'])
  })

  it('saves, adds a page, sets a color, deletes and resets on the public one alone', async () => {
    const fetchMock = serve()
    await open(fetchMock)

    await press('Edit layout')
    await press('Add panel')
    await press('Network')
    await press('Save layout')
    await userEvent.click(await screen.findByRole('button', { name: 'Add page' }))
    await press('Create page')

    await press('Colors')
    await userEvent.click(screen.getAllByRole('radio', { checked: false })[0])
    await press('Save colors')

    await press('Page config')
    await press(/^Delete “/)
    await press('Delete page')
    await press('Page config')
    await press('Reset dashboard')
    await press('Reset dashboard')

    const requests = configurationRequests(fetchMock)
    expect(requests.map((request) => request.split(' ')[0])).toEqual([
      'GET',
      'PUT',
      'PUT',
      'PUT',
      'PUT',
      'DELETE',
    ])
    expect(requests.filter((request) => !request.endsWith(' /api/public-dashboard'))).toEqual([])
  })

  it('names the public dashboard before it deletes anything of it', async () => {
    await open()
    await press('Page config')

    await press('Delete “Show”')
    expect(within(pageConfig()).getByRole('group', { name: 'Confirm delete' })).toHaveTextContent(
      'Delete “Show” and its 2 panels? This changes the public dashboard and cannot be undone.',
    )
    await press('Cancel')
    await press('Reset dashboard')
    expect(within(pageConfig()).getByRole('group', { name: 'Confirm reset' })).toHaveTextContent(
      'go back to the default? This changes the public dashboard and cannot be undone.',
    )
  })

  it('offers every panel but the logs, which the public feed cannot fill', async () => {
    await open()
    await press('Edit layout')
    await press('Add panel')

    const palette = screen.getByRole('dialog', { name: 'Panel palette' })
    expect(within(palette).getByRole('button', { name: 'Inference requests' })).toBeInTheDocument()
    expect(within(palette).queryByRole('button', { name: 'Logs' })).not.toBeInTheDocument()
  })

  it('says since when the retained figures count, without a reset the server would refuse', async () => {
    await open(serve({ publicDocument: stored(pageOf('show', 'Show', 'engine-requests')) }))
    receive()

    await press(/^Retained since /)

    expect(screen.getByRole('dialog', { name: 'Retained figures' })).toHaveTextContent(
      /on engine-3fa9c1d0/,
    )
    expect(screen.queryByRole('button', { name: /Reset retained/ })).not.toBeInTheDocument()
  })
})

describe('the engines the editor offers for a panel and a page', () => {
  const gemma = { ...publicEngine().model!, name: 'google/gemma-3-27b' }
  const texts = (elements: HTMLElement[]) => elements.map((element) => element.textContent)

  /** Every engine that is offered, without the choices before them. */
  async function openLists() {
    await press('Page config')
    const sources = screen.getByRole('group', { name: 'Model shown' })
    const page = texts(within(sources).getAllByRole('button')).slice(2)
    await press('Page config')
    await press('Edit layout')
    await press('Configure Latency')
    const pins = screen.getByLabelText('Source')
    return { page, panel: texts(within(pins).getAllByRole('option')).slice(1) }
  }

  it('are told apart by their models', async () => {
    await open()
    receive([publicEngine(), publicEngine(OTHER_ALIAS, { model: gemma })])

    expect(await openLists()).toEqual({
      page: ['Qwen3-8B — vLLM', 'gemma-3-27b — vLLM'],
      panel: ['Qwen3-8B, vLLM', 'gemma-3-27b, vLLM'],
    })
  })

  it('have their aliases where their models are the same', async () => {
    await open()
    receive()

    expect(await openLists()).toEqual({
      page: [`Qwen3-8B — vLLM ${ALIAS}`, `Qwen3-8B — vLLM ${OTHER_ALIAS}`],
      panel: [`Qwen3-8B, vLLM ${ALIAS}`, `Qwen3-8B, vLLM ${OTHER_ALIAS}`],
    })
  })
})

describe('the banner of the public dashboard', () => {
  const SAYS = 'Public dashboard. Anyone can see it on port 4000.'

  it('says which dashboard this is, also during an edit', async () => {
    await open()
    expect(header()).toHaveTextContent(SAYS)

    await press('Edit layout')
    expect(header()).toHaveTextContent('Editing Show')
    expect(header()).toHaveTextContent(SAYS)
  })

  it('says so on a phone, in either state', async () => {
    stubWindowWidth(390)
    await open()
    expect(header()).toHaveTextContent(SAYS)

    await press('Open menu')
    await press('Edit layout')
    expect(header()).toHaveTextContent('Editing Show')
    expect(header()).toHaveTextContent(SAYS)
  })

  it.each([
    ['cannot be reached', () => serveNothing()],
    ['cannot read it', () => serve({ getStatus: 500 })],
  ])('says so where the server %s', async (_why, server) => {
    await open(server())
    expect(header()).toHaveTextContent('Public dashboard. Anyone can see it')
  })

  it.each([
    ['in the banner', 1280],
    ['in the menu of a phone', 390],
  ])('leads to the public address and back to the private dashboard, %s', async (_where, width) => {
    stubWindowWidth(width)
    await open()
    if (width === 390) await press('Open menu')

    const publicAddress = within(header()).getByRole('link', { name: 'Open public address' })
    expect(publicAddress).toHaveAttribute('href', 'http://localhost:4000/')
    expect(publicAddress).toHaveAttribute('target', '_blank')
    const back = within(header()).getByRole('link', { name: 'Back to private dashboard' })
    expect(back).toHaveAttribute('href', '/')
    expect(loadsAPage(back)).toBe(true)
  })
})

describe('the addresses of the public dashboard’s pages', () => {
  it('stand under /public, in the tabs and in the address bar', async () => {
    await open()

    const tab = screen.getByRole('link', { name: 'Wall Display' })
    expect(tab).toHaveAttribute('href', '/public/pages/wall/wall-display')
    await userEvent.click(tab)
    expect(window.location.pathname).toBe('/public/pages/wall/wall-display')
    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument()
  })

  it('stay there for a new page, a renamed one and a deleted one', async () => {
    await open()

    await press('Add page')
    await press('Create page')
    expect(window.location.pathname).toBe('/public/pages/standard')

    await press('Page config')
    const name = within(pageConfig()).getByLabelText('Page name')
    await userEvent.clear(name)
    await userEvent.type(name, 'Fair')
    await press('Rename')
    expect(window.location.pathname).toBe('/public/pages/standard/fair')

    await press('Page config')
    await press('Delete “Fair”')
    await press('Delete page')
    expect(window.location.pathname).toBe('/public/pages/wall/wall-display')
  })

  it('lead from a page that is gone to the public dashboard, not to the private one', async () => {
    await open(serve(), '/public/pages/watch')

    expect(screen.getByRole('link', { name: 'Back to the dashboard' })).toHaveAttribute(
      'href',
      '/public/',
    )
  })
})

describe('what the browser keeps of the two dashboards', () => {
  it('is kept apart, but for the theme', async () => {
    const fetchMock = serve()
    await open(fetchMock, '/')
    receive()
    await userEvent.click(screen.getByRole('link', { name: 'Mine' }))
    await userEvent.selectOptions(screen.getByLabelText('Engine rotation'), 'Rotate every 10 s')
    await press('Night theme')
    const kept = { ...window.localStorage }
    cleanup()
    MockWebSocket.instances = []

    await open(fetchMock, '/public')
    receive()
    // It opens on its own first page, though the private one was left on `wall`.
    expect(screen.getByRole('region', { name: 'Latency' })).toBeInTheDocument()
    expect(screen.getByLabelText('Engine rotation')).toHaveDisplayValue('Rotation off')
    expect(screen.getByRole('button', { name: 'Day theme' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('link', { name: 'Show' }))
    await userEvent.selectOptions(screen.getByLabelText('Statistic display mode'), 'p99')
    expect(window.localStorage).toMatchObject(kept)
  })
})

describe('the public dashboard while the server has none', () => {
  it('says how to have one and leads back, with no feed left open', async () => {
    await open(serve({ publicPort: undefined }))

    expect(screen.getByRole('main')).toHaveTextContent(/The public dashboard is off.*--public-port/)
    expect(screen.getByRole('link', { name: 'Back to private dashboard' })).toHaveAttribute(
      'href',
      '/',
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(MockWebSocket.instances.map(({ readyState }) => readyState)).toEqual([3])
  })
})

describe('the way there from the private dashboard', () => {
  const entry = () => screen.queryByRole('link', { name: 'Public dashboard' })

  it.each([
    ['in the header', 1280],
    ['in the menu of a phone', 390],
  ])('is %s while the server has a public dashboard', async (_where, width) => {
    stubWindowWidth(width)
    const fetchMock = serve()
    await open(fetchMock, '/')
    if (width === 390) await press('Open menu')

    expect(header()).toContainElement(entry())
    expect(entry()).toHaveAttribute('href', '/public')
    expect(loadsAPage(entry()!)).toBe(true)
    expect(configurationRequests(fetchMock)).toEqual(['GET /api/dashboard'])
    expect(header()).not.toHaveTextContent('Anyone can see it')
  })

  it.each([
    ['has none', () => serve({ publicPort: undefined })],
    ['cannot be reached', () => serveNothing()],
  ])('is not there where the server %s', async (_why, server) => {
    await open(server(), '/')

    expect(screen.getByRole('button', { name: 'Page config' })).toBeInTheDocument()
    expect(entry()).not.toBeInTheDocument()
  })
})
