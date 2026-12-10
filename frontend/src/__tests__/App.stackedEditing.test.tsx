import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'

// Editing a page on a phone, through the application seam: real routing, real
// configuration loading and saving over the fetch stub, and the shared jsdom
// grid substitute standing in for the layout engine.
//
// Below the breakpoint the page is stacked into one column derived from the
// desktop arrangement. Everything an edit session offers works there except
// moving and resizing, and what it saves is the desktop arrangement, exactly as
// a desktop would save it. Where the engine puts a panel in the column, and
// whether it is scrolled to, is measurement: that is the browser suite's.
substituteWebSocket()

const PHONE = 390
const DESKTOP = 1280

/**
 * Every element measured `width` px wide. jsdom measures nothing, so the
 * dashboard only knows the width it is told; `resize` tells it the window
 * changed, as turning a phone or dragging a window's edge does.
 */
function measureAt(initial: number) {
  const original = globalThis.ResizeObserver
  const observers = new Set<Observer>()
  let width = initial

  class Observer {
    private readonly callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    report() {
      this.callback(
        [{ contentRect: { width, height: 600 } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      )
    }
    observe() {
      observers.add(this)
      this.report()
    }
    unobserve() {}
    disconnect() {
      observers.delete(this)
    }
  }
  globalThis.ResizeObserver = Observer as unknown as typeof ResizeObserver

  return {
    resize(next: number) {
      width = next
      act(() => observers.forEach((observer) => observer.report()))
    },
    restore() {
      globalThis.ResizeObserver = original
    },
  }
}

let viewport: ReturnType<typeof measureAt>

function storedDocument(panels: unknown[]): string {
  return JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [{ id: 'watch', name: 'Watch', panels }],
  })
}

/** Two panels side by side across the top, leaving the rest of the page free. */
function twoPanels(): unknown[] {
  return [
    { id: 'cpu', type: 'cpu-utilization', geometry: { x: 0, y: 0, w: 6, h: 3 } },
    { id: 'mem', type: 'memory', geometry: { x: 9, y: 0, w: 3, h: 3 } },
  ]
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
const palette = () => screen.getByRole('region', { name: 'Panel palette' })
const settings = () => screen.getByRole('dialog', { name: / settings$/ })

async function addPanelOfType(title: string) {
  await userEvent.click(button('Add panel'))
  await userEvent.click(within(palette()).getByRole('button', { name: title }))
}

/** The panels of the one page in the single write the spec expects. */
async function saved(fetchMock: FetchMock): Promise<Array<Record<string, unknown>>> {
  await userEvent.click(button('Save layout'))
  await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
  return JSON.parse(configurationWrites(fetchMock)[0]).pages[0].panels
}

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
  viewport = measureAt(PHONE)
})

afterEach(() => {
  viewport.restore()
})

describe('a page stacked on a phone', () => {
  it('offers Edit layout, and the session it opens moves and resizes nothing', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    await userEvent.click(button('Edit layout'))

    expect(button('Save layout')).toBeEnabled()
    expect(screen.getByText('Move and resize on a wider screen.')).toBeInTheDocument()
    // No drag or resize can start, and nothing the stacked column reports is
    // taken as an arrangement.
    expect(gridSubstitute.options().staticGrid).toBe(true)
    expect(gridSubstitute.acceptsLayoutChanges()).toBe(false)
    expect(screen.getByRole('button', { name: 'Configure CPU' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove CPU' })).toBeInTheDocument()
  })

  it('says nothing about rearranging while the page is only being read', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    expect(screen.queryByText(/wider/)).not.toBeInTheDocument()
  })

  it('adds a panel in the first free slot of the desktop arrangement', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await userEvent.click(button('Edit layout'))

    await addPanelOfType('GPU Power')

    screen.getByRole('region', { name: 'GPU Power' })
    // A GPU Power panel is three cells square, and the first three free
    // columns on the top row are between the two panels already there.
    expect((await saved(fetchMock)).find((panel) => panel.id === 'gpu-power')).toMatchObject({
      geometry: { x: 6, y: 0, w: 3, h: 3 },
    })
  })

  it('says so, and adds nothing, when the page has no room', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(fullPage()) })
    await openPage(fetchMock)
    await userEvent.click(button('Edit layout'))

    await addPanelOfType('GPU Power')

    expect(screen.getByRole('alert')).toHaveTextContent(/no room for .GPU Power. on this page/i)
    expect(screen.queryByRole('region', { name: 'GPU Power' })).not.toBeInTheDocument()
  })

  it('removes a panel in one click, and Undo puts it back where it was', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await userEvent.click(button('Edit layout'))

    await userEvent.click(button('Remove Memory'))
    expect(screen.queryByRole('region', { name: 'Memory' })).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Removed “Memory”. Undo')

    await userEvent.click(button('Undo'))
    screen.getByRole('region', { name: 'Memory' })
    expect(gridSubstitute.geometry().get('mem')).toEqual({ x: 9, y: 0, w: 3, h: 3 })
  })

  it('retitles a panel from its gear', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await userEvent.click(button('Edit layout'))

    await userEvent.click(button('Configure CPU'))
    await userEvent.type(within(settings()).getByLabelText('Title'), 'Grace load')
    await userEvent.click(within(settings()).getByRole('button', { name: 'Done' }))

    screen.getByRole('region', { name: 'Grace load' })
    expect((await saved(fetchMock))[0]).toMatchObject({ id: 'cpu', title: 'Grace load' })
  })

  it('asks before discarding changes, and discarding puts the stored page back', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await userEvent.click(button('Edit layout'))
    await userEvent.click(button('Remove Memory'))

    await userEvent.click(button('Discard'))
    await userEvent.click(button('Discard changes'))

    screen.getByRole('region', { name: 'Memory' })
    expect(button('Edit layout')).toBeInTheDocument()
    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it('saves exactly the document the same edits save on a desktop', async () => {
    /** Add, retitle and remove, then save: what the server is sent. */
    async function editAndSave(width: number): Promise<unknown> {
      viewport.resize(width)
      const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
      await openPage(fetchMock)
      await userEvent.click(button('Edit layout'))

      await addPanelOfType('GPU Power')
      await userEvent.click(button('Configure CPU'))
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

describe('a session that crosses the breakpoint', () => {
  it('keeps every edit, made on either side, and saves them all', async () => {
    viewport.resize(DESKTOP)
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)
    await userEvent.click(button('Edit layout'))

    // On the desktop: a move, and a retitle.
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 3, w: 3, h: 3 }]))
    await userEvent.click(button('Configure CPU'))
    await userEvent.type(within(settings()).getByLabelText('Title'), 'Grace load')
    await userEvent.click(within(settings()).getByRole('button', { name: 'Done' }))

    // Narrowed: still the same session, with the same edits in it.
    viewport.resize(PHONE)
    expect(screen.getByText('Move and resize on a wider screen.')).toBeInTheDocument()
    screen.getByRole('region', { name: 'Grace load' })
    expect(gridSubstitute.geometry().get('mem')).toEqual({ x: 0, y: 3, w: 3, h: 3 })
    await addPanelOfType('GPU Power')

    // Widened again, and saved from there.
    viewport.resize(DESKTOP)
    expect(gridSubstitute.acceptsLayoutChanges()).toBe(true)
    expect(await saved(fetchMock)).toEqual([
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
    await userEvent.click(within(palette()).getByRole('button', { name: 'GPU Power' }))

    screen.getByRole('region', { name: 'GPU Power' })
    expect(gridSubstitute.geometry().get('gpu-power')).toEqual({ x: 0, y: 0, w: 3, h: 3 })
  })
})
