import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import {
  configurationResponse,
  configurationWrites,
  serveConfiguration,
  type FetchMock,
} from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { stubWindowWidth } from '../test/windowWidth'
import { loadDashboardConfiguration } from '../lib/dashboard/load'
import { DASHBOARD_SCHEMA_VERSION, serializeDashboardDocument } from '../lib/dashboard/schema'

// Editing a page on a phone, through the application seam: real routing, real
// configuration loading and saving over the fetch stub, and the shared jsdom
// grid substitute standing in for the layout engine.
//
// Below the breakpoint the page is stacked into one column. Everything an edit
// session offers works there except resizing, and what it saves is the desktop
// arrangement, exactly as a desktop would save it. Moving a panel changes its
// turn in the column, which is saved beside that arrangement as the phone order.
// Dragging, and whether a panel is scrolled to, is measurement: that is the
// browser suite's.
substituteWebSocket()

const PHONE = 390
const DESKTOP = 1280

const EDIT_HINT = 'Hold a header to move it. Resize on a wider screen.'

let viewport: ReturnType<typeof stubWindowWidth>

function storedDocument(panels: unknown[], phoneOrder?: string[]): string {
  return JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [{ id: 'watch', name: 'Watch', phoneOrder, panels }],
  })
}

/** Two panels side by side across the top, leaving the rest of the page free. */
function twoPanels(): unknown[] {
  return [
    { id: 'cpu', type: 'cpu-utilization', geometry: { x: 0, y: 0, w: 6, h: 3 } },
    { id: 'mem', type: 'memory', geometry: { x: 9, y: 0, w: 3, h: 3 } },
  ]
}

/** The two above and one under them: read as CPU utilization, Memory, Disk I/O. */
function threePanels(): unknown[] {
  return [...twoPanels(), { id: 'disk', type: 'disk-io', geometry: { x: 0, y: 3, w: 12, h: 2 } }]
}

/** A page with no free cell at all. */
function fullPage(): unknown[] {
  return [{ id: 'cpu', type: 'cpu-utilization', geometry: { x: 0, y: 0, w: 12, h: 8 } }]
}

/** Opens the page at its own URL and settles the configuration it loads. */
async function openPage(fetchMock: FetchMock) {
  window.history.replaceState(null, '', '/pages/watch')
  render(<App />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
}

const button = (name: string) => screen.getByRole('button', { name })
const palette = () => screen.getByRole('dialog', { name: 'Panel palette' })
const settings = () => screen.getByRole('dialog', { name: / settings$/ })

async function addPanelOfType(title: string) {
  await userEvent.click(button('Add panel'))
  await userEvent.click(within(palette()).getByRole('button', { name: title }))
}

/** On a phone the button is in the menu. */
async function editLayout() {
  const burger = screen.queryByRole('button', { name: 'Open menu' })
  if (burger) await userEvent.click(burger)
  await userEvent.click(button('Edit layout'))
}

/** The one page in the single write the spec expects. */
async function savedPage(fetchMock: FetchMock): Promise<Record<string, unknown>> {
  await userEvent.click(button('Save layout'))
  await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
  return JSON.parse(configurationWrites(fetchMock)[0]).pages[0]
}

/** Its panels. */
const saved = async (fetchMock: FetchMock) =>
  (await savedPage(fetchMock)).panels as Array<Record<string, unknown>>

/** The panels by title, in the order they are on the page. */
const shown = () => screen.getAllByRole('region').map((panel) => panel.getAttribute('aria-label'))

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
  viewport = stubWindowWidth(PHONE)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a page stacked on a phone', () => {
  it('offers Edit layout, and the session it opens moves no panel to other cells', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    await editLayout()

    expect(button('Save layout')).toBeEnabled()
    expect(screen.getByText(EDIT_HINT)).toBeInTheDocument()
    // The engine drags and resizes nothing, and nothing the stacked column
    // reports is taken as an arrangement.
    expect(gridSubstitute.options().staticGrid).toBe(true)
    expect(gridSubstitute.acceptsLayoutChanges()).toBe(false)
    expect(screen.getByRole('button', { name: 'Configure CPU utilization' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove CPU utilization' })).toBeInTheDocument()
  })

  it('says nothing about rearranging while the page is only being read', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    expect(screen.queryByText(/wider/)).not.toBeInTheDocument()
  })

  it('adds a panel in the first free slot of the desktop arrangement', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await editLayout()

    await addPanelOfType('GPU power')

    screen.getByRole('region', { name: 'GPU power' })
    // A GPU power panel is three cells square, and the first three free
    // columns on the top row are between the two panels already there.
    expect((await saved(fetchMock)).find((panel) => panel.id === 'gpu-power')).toMatchObject({
      geometry: { x: 6, y: 0, w: 3, h: 3 },
    })
  })

  it('says so, and adds nothing, when the page has no room', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(fullPage()) })
    await openPage(fetchMock)
    await editLayout()

    await addPanelOfType('GPU power')

    expect(screen.getByRole('alert')).toHaveTextContent(/no room for .GPU power. on this page/i)
    expect(screen.queryByRole('region', { name: 'GPU power' })).not.toBeInTheDocument()
  })

  it('removes a panel in one click, and Undo puts it back where it was', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await editLayout()

    await userEvent.click(button('Remove Memory'))
    expect(screen.queryByRole('region', { name: 'Memory' })).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Removed “Memory”.')

    await userEvent.click(button('Undo'))
    screen.getByRole('region', { name: 'Memory' })
    expect(gridSubstitute.geometry().get('mem')).toEqual({ x: 9, y: 0, w: 3, h: 3 })
  })

  it('retitles a panel from its gear', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await editLayout()

    await userEvent.click(button('Configure CPU utilization'))
    // The settings themselves, not their first field: that would bring up the
    // phone's keyboard.
    expect(settings()).toHaveFocus()
    await userEvent.type(within(settings()).getByLabelText('Title'), 'Grace load')
    await userEvent.click(within(settings()).getByRole('button', { name: 'Done' }))

    screen.getByRole('region', { name: 'Grace load' })
    expect((await saved(fetchMock))[0]).toMatchObject({ id: 'cpu', title: 'Grace load' })
  })

  it('asks before discarding changes, and discarding puts the stored page back', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await editLayout()
    await userEvent.click(button('Remove Memory'))

    await userEvent.click(button('Discard'))
    await userEvent.click(button('Discard changes'))

    screen.getByRole('region', { name: 'Memory' })
    expect(button('Open menu')).toBeInTheDocument()
    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it('saves exactly the document the same edits save on a desktop', async () => {
    /** Add, retitle and remove, then save: what the server is sent. */
    async function editAndSave(width: number): Promise<unknown> {
      viewport.resize(width)
      const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
      await openPage(fetchMock)
      await editLayout()

      await addPanelOfType('GPU power')
      await userEvent.click(button('Configure CPU utilization'))
      await userEvent.type(within(settings()).getByLabelText('Title'), 'Grace load')
      await userEvent.click(within(settings()).getByRole('button', { name: 'Done' }))
      await userEvent.click(button('Remove Memory'))

      await saved(fetchMock)
      const written = JSON.parse(configurationWrites(fetchMock)[0])
      cleanup()
      gridSubstitute.reset()
      return written
    }

    const fromPhone = await editAndSave(PHONE)
    const fromDesktop = await editAndSave(DESKTOP)

    expect(fromPhone).toEqual(fromDesktop)
  })
})

describe('the order of the panels on a phone', () => {
  /** Opens the page on a phone and an edit session on it. */
  async function editOn(phoneOrder?: string[]) {
    const fetchMock = serveConfiguration({ document: storedDocument(threePanels(), phoneOrder) })
    await openPage(fetchMock)
    await editLayout()
    return fetchMock
  }

  it('is the stored one, and a desktop shows its own', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument(threePanels(), ['disk', 'cpu', 'mem']),
    })
    await openPage(fetchMock)

    expect(shown()).toEqual(['Disk I/O', 'CPU utilization', 'Memory'])
    viewport.resize(DESKTOP)
    expect(shown()).toEqual(['CPU utilization', 'Memory', 'Disk I/O'])
  })

  it('is changed one place at a time, and saved beside panels that stay as they were', async () => {
    const fetchMock = await editOn()
    const { panels: before } = JSON.parse(
      serializeDashboardDocument(loadDashboardConfiguration(storedDocument(threePanels())).document),
    ).pages[0]

    await userEvent.click(button('Move Disk I/O up'))
    expect(shown()).toEqual(['CPU utilization', 'Disk I/O', 'Memory'])
    await userEvent.click(button('Move CPU utilization down'))
    expect(shown()).toEqual(['Disk I/O', 'CPU utilization', 'Memory'])

    expect(await savedPage(fetchMock)).toEqual({
      id: 'watch',
      name: 'Watch',
      phoneOrder: ['disk', 'cpu', 'mem'],
      panels: before,
    })
    // And it is what the page goes on showing.
    expect(shown()).toEqual(['Disk I/O', 'CPU utilization', 'Memory'])
  })

  it('goes no further than the ends of the column', async () => {
    await editOn()

    expect(button('Move CPU utilization up')).toHaveAttribute('aria-disabled', 'true')
    expect(button('Move CPU utilization down')).toHaveAttribute('aria-disabled', 'false')
    expect(button('Move Disk I/O down')).toHaveAttribute('aria-disabled', 'true')

    await userEvent.click(button('Move CPU utilization up'))
    await userEvent.click(button('Move Disk I/O down'))
    expect(shown()).toEqual(['CPU utilization', 'Memory', 'Disk I/O'])
  })

  it('is said to a screen reader when it changes', async () => {
    await editOn()
    await userEvent.click(button('Move Disk I/O up'))

    const said = screen.getByText('Disk I/O is now 2 of 3.')
    expect(said).toHaveAttribute('aria-live', 'polite')
  })

  it('is a change that Discard asks about and takes back', async () => {
    const fetchMock = await editOn(['disk', 'cpu', 'mem'])
    await userEvent.click(button('Move Memory up'))
    expect(shown()).toEqual(['Disk I/O', 'Memory', 'CPU utilization'])

    await userEvent.click(button('Discard'))
    await userEvent.click(button('Discard changes'))

    expect(shown()).toEqual(['Disk I/O', 'CPU utilization', 'Memory'])
    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it('is no change once every panel is back where it was', async () => {
    await editOn()
    await userEvent.click(button('Move Disk I/O up'))
    await userEvent.click(button('Move Disk I/O down'))
    await userEvent.click(button('Discard'))

    // Nothing to lose, so nothing is asked.
    expect(button('Open menu')).toBeInTheDocument()
  })

  it('is not stored once it is the reading order again', async () => {
    const fetchMock = await editOn(['cpu', 'disk', 'mem'])
    await userEvent.click(button('Move Disk I/O down'))

    expect(await savedPage(fetchMock)).not.toHaveProperty('phoneOrder')
  })

  it('has a removed panel back in its turn after Undo', async () => {
    await editOn(['disk', 'mem', 'cpu'])
    await userEvent.click(button('Remove Memory'))
    expect(shown()).toEqual(['Disk I/O', 'CPU utilization'])

    await userEvent.click(button('Undo'))
    expect(shown()).toEqual(['Disk I/O', 'Memory', 'CPU utilization'])
  })

  it('names no panel that is gone, and gives a new one its turn on a desktop', async () => {
    const fetchMock = await editOn(['disk', 'mem', 'cpu'])
    await userEvent.click(button('Remove Memory'))
    // The same type again, so the same id, in the same free cells: after CPU
    // utilization, where a desktop has it.
    await addPanelOfType('Memory')
    expect(shown()).toEqual(['Disk I/O', 'CPU utilization', 'Memory'])

    expect((await savedPage(fetchMock)).phoneOrder).toEqual(['disk', 'cpu'])
  })

  it('goes through a desktop edit unchanged', async () => {
    viewport.resize(DESKTOP)
    const fetchMock = await editOn(['disk', 'mem', 'cpu'])
    expect(screen.queryByRole('button', { name: /^Move / })).not.toBeInTheDocument()
    act(() => gridSubstitute.moved([{ id: 'mem', x: 6, y: 5, w: 3, h: 3 }]))

    const page = await savedPage(fetchMock)
    expect(page.phoneOrder).toEqual(['disk', 'mem', 'cpu'])
    expect(page.panels).toContainEqual(
      expect.objectContaining({ id: 'mem', geometry: { x: 6, y: 5, w: 3, h: 3 } }),
    )
  })

  it('stays with the page when it is renamed', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument(threePanels(), ['disk', 'cpu', 'mem']),
    })
    await openPage(fetchMock)
    await userEvent.click(button('Open menu'))
    await userEvent.click(button('Page config'))
    await userEvent.clear(screen.getByRole('textbox', { name: 'Page name' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Page name' }), 'Night watch')
    await userEvent.click(button('Rename'))

    await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
    expect(JSON.parse(configurationWrites(fetchMock)[0]).pages[0]).toMatchObject({
      name: 'Night watch',
      phoneOrder: ['disk', 'cpu', 'mem'],
    })
  })
})

describe('a session that crosses the breakpoint', () => {
  it('keeps every edit, made on either side, and saves them all', async () => {
    viewport.resize(DESKTOP)
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await editLayout()

    // On the desktop: a move, and a retitle.
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 3, w: 3, h: 3 }]))
    await userEvent.click(button('Configure CPU utilization'))
    await userEvent.type(within(settings()).getByLabelText('Title'), 'Grace load')
    await userEvent.click(within(settings()).getByRole('button', { name: 'Done' }))

    // Narrowed: still the same session, with the same edits in it.
    viewport.resize(PHONE)
    expect(screen.getByText(EDIT_HINT)).toBeInTheDocument()
    screen.getByRole('region', { name: 'Grace load' })
    expect(gridSubstitute.geometry().get('mem')).toEqual({ x: 0, y: 3, w: 3, h: 3 })
    await addPanelOfType('GPU power')
    await userEvent.click(button('Move Memory up'))

    // Widened again, and saved from there.
    viewport.resize(DESKTOP)
    expect(gridSubstitute.acceptsLayoutChanges()).toBe(true)
    const page = await savedPage(fetchMock)
    expect(page.phoneOrder).toEqual(['cpu', 'mem', 'gpu-power'])
    expect(page.panels).toEqual([
      expect.objectContaining({ id: 'cpu', title: 'Grace load', geometry: { x: 0, y: 0, w: 6, h: 3 } }),
      expect.objectContaining({ id: 'mem', geometry: { x: 0, y: 3, w: 3, h: 3 } }),
      expect.objectContaining({ id: 'gpu-power', geometry: { x: 6, y: 0, w: 3, h: 3 } }),
    ])
  })
})

describe('an empty page on a phone', () => {
  it('offers Add panels, which opens the session with the palette open', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([]) })
    await openPage(fetchMock)

    expect(screen.queryByText(/wider window/)).not.toBeInTheDocument()
    await userEvent.click(button('Add panels'))
    await userEvent.click(within(palette()).getByRole('button', { name: 'GPU power' }))

    screen.getByRole('region', { name: 'GPU power' })
    expect(gridSubstitute.geometry().get('gpu-power')).toEqual({ x: 0, y: 0, w: 3, h: 3 })
  })
})
