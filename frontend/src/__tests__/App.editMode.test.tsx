import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import { GRID_COLUMNS, GRID_MAX_ROWS } from '../lib/dashboard/grid'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import type { MetricsSnapshot } from '../types/metrics'

// Edit mode (#83) through the application seam: real routing, real
// configuration loading and saving over the fetch stub, real panels reading the
// real store. The grid library is the shared jsdom substitute, which records
// what the grid was mounted with and lets a spec report the geometry a drag
// would have produced. Whether a real drag produces it — and what the operator
// sees when the page has no room — is the browser suite (#87); jsdom has no
// layout engine to drag in.
substituteWebSocket()

const GIB = 1_073_741_824

function storedDocument(panels: unknown[]): string {
  return JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [{ id: 'watch', name: 'Watch', panels }],
  })
}

/** Two panels side by side, filling the top half of the page. */
function twoPanels(): unknown[] {
  return [
    { id: 'cpu', type: 'cpu-utilization', geometry: { x: 0, y: 0, w: 6, h: 4 } },
    { id: 'mem', type: 'memory', geometry: { x: 6, y: 0, w: 6, h: 4 } },
  ]
}

function snapshot(cpuPercent: number, timestampMs: number): MetricsSnapshot {
  return {
    timestamp_ms: timestampMs,
    gpu: {
      index: 0,
      name: 'NVIDIA GB10',
      utilization_percent: 40,
      memory_total_bytes: 96 * GIB,
      memory_used_bytes: 24 * GIB,
      temperature_celsius: 55,
      power_watts: 180,
      power_limit_watts: 300,
      clock_graphics_mhz: 1900,
      clock_sm_mhz: 1900,
      clock_memory_mhz: 8000,
      fan_speed_percent: 30,
      pcie_rx_bytes_per_sec: 4_194_304,
      pcie_tx_bytes_per_sec: 2_097_152,
    },
    // The per-core value is held fixed so the aggregate is the only number the
    // CPU panel shows that this spec moves.
    cpu: { name: 'Grace CPU', aggregate_percent: cpuPercent, per_core: [{ id: 0, usage_percent: 7 }] },
    memory: {
      total_bytes: 128 * GIB,
      display_total_bytes: 128 * GIB,
      used_bytes: 64 * GIB,
      available_bytes: 64 * GIB,
      cached_bytes: 8 * GIB,
      gpu_estimated_bytes: 24 * GIB,
      gpu_memory_total_bytes: null,
      gpu_memory_used_bytes: null,
      is_unified: true,
    },
    disk: { name: 'nvme0n1', read_bytes_per_sec: 0, write_bytes_per_sec: 0 },
    network: { name: 'enp1s0', rx_bytes_per_sec: 0, tx_bytes_per_sec: 0 },
    engines: [],
    gpu_events: [],
  }
}

function receive(metrics: MetricsSnapshot) {
  act(() => MockWebSocket.instances[0].receive(JSON.stringify(metrics)))
}

async function configurationSettles(fetchMock: FetchMock) {
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
}

/** Opens the page at its own URL and settles the configuration it loads. */
async function openPage(fetchMock: FetchMock) {
  window.history.replaceState(null, '', '/pages/watch')
  render(<App />)
  await configurationSettles(fetchMock)
}

const editLayout = () => screen.getByRole('button', { name: 'Edit layout' })
const saveLayout = () => screen.getByRole('button', { name: 'Save layout' })
const discard = () => screen.getByRole('button', { name: 'Discard' })
const discardChanges = () => screen.getByRole('button', { name: 'Discard changes' })
const keepEditing = () => screen.getByRole('button', { name: 'Keep editing' })
const discardQuestion = () => screen.queryByRole('group', { name: 'Confirm discard' })

/** Asks the window whether it may unload, as a reload or a closed tab does. */
function unloadIsHeld(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

/** The geometry the grid holds for one panel, as the document would store it. */
function placement(id: string) {
  return gridSubstitute.geometry().get(id)
}

/** The panels of the one page in the single write the spec expects. */
function savedPanels(fetchMock: FetchMock): Array<Record<string, unknown>> {
  const writes = configurationWrites(fetchMock)
  expect(writes).toHaveLength(1)
  return JSON.parse(writes[0]).pages[0].panels
}

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
})

describe('entering and leaving edit mode', () => {
  it('leaves the page static until the operator asks to edit it', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    // Nothing drags, and no layout change has anywhere to be reported to.
    expect(gridSubstitute.options().staticGrid).toBe(true)
    expect(gridSubstitute.acceptsLayoutChanges()).toBe(false)
    expect(screen.queryByRole('button', { name: 'Save layout' })).not.toBeInTheDocument()

    await userEvent.click(editLayout())

    expect(gridSubstitute.options().staticGrid).toBe(false)
    expect(gridSubstitute.acceptsLayoutChanges()).toBe(true)
    // The row cap becomes the engine's business for the session, which is what
    // makes running out of room a state rather than a scrollbar.
    expect(gridSubstitute.options().maxRow).toBe(GRID_MAX_ROWS)
  })

  it('puts the page back to static when the session ends', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    await userEvent.click(editLayout())
    await userEvent.click(discard())

    expect(gridSubstitute.options().staticGrid).toBe(true)
    // The cap is off — as the row count a page can never reach, one per cell,
    // and never as zero, which the library reads as a cap of none and compacts
    // the whole page into.
    expect(gridSubstitute.options().maxRow).toBe(GRID_COLUMNS * GRID_MAX_ROWS)
    expect(editLayout()).toBeInTheDocument()
  })
})

describe('saving and discarding a rearranged page', () => {
  it('writes the new layout on an explicit save, and a reload comes back to it', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 12, h: 4 }]))

    expect(placement('mem')).toEqual({ x: 0, y: 4, w: 12, h: 4 })

    await userEvent.click(saveLayout())

    await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
    const written = savedPanels(fetchMock)
    expect(written.map((panel) => [panel.id, panel.geometry])).toEqual([
      ['cpu', { x: 0, y: 0, w: 6, h: 4 }],
      ['mem', { x: 0, y: 4, w: 12, h: 4 }],
    ])
    // The session is over — saved work is not still pending.
    expect(editLayout()).toBeInTheDocument()

    // A reload against what was stored lands on the arrangement that was saved.
    screen.getByRole('region', { name: 'Memory' })
    const reloaded = serveConfiguration({ document: JSON.stringify(JSON.parse(configurationWrites(fetchMock)[0])) })
    gridSubstitute.reset()
    await openPage(reloaded)

    expect(placement('mem')).toEqual({ x: 0, y: 4, w: 12, h: 4 })
  })

  it('discards the session without ever telling the server', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 12, h: 4 }]))
    await userEvent.click(discard())
    await userEvent.click(discardChanges())

    expect(configurationWrites(fetchMock)).toEqual([])
    // The page is back to the stored arrangement, panel for panel.
    expect(placement('mem')).toEqual({ x: 6, y: 0, w: 6, h: 4 })
    expect(editLayout()).toBeInTheDocument()
  })

  it('writes nothing while the operator is still dragging', async () => {
    // Intermediate positions are not shared state: the configuration is one
    // document for the whole instance, and every save replaces it.
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 6, h: 4 }]))
    act(() => gridSubstitute.moved([{ id: 'mem', x: 3, y: 4, w: 6, h: 4 }]))
    act(() => gridSubstitute.moved([{ id: 'mem', x: 6, y: 4, w: 6, h: 4 }]))

    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it('normalizes what the grid reports before it is stored', async () => {
    // The library omits values equal to its own defaults, so a 1×1 panel comes
    // back with neither width nor height. What lands on disk describes itself.
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 11, y: 7 }]))
    await userEvent.click(saveLayout())

    await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
    expect(savedPanels(fetchMock)[1].geometry).toEqual({ x: 11, y: 7, w: 1, h: 1 })
  })
})

describe('discarding a session that holds changes', () => {
  it('ends an unchanged session in one click', async () => {
    await openPage(serveConfiguration({ document: storedDocument(twoPanels()) }))

    await userEvent.click(editLayout())
    await userEvent.click(discard())

    expect(discardQuestion()).not.toBeInTheDocument()
    expect(editLayout()).toBeInTheDocument()
  })

  it('asks before throwing a changed session away', async () => {
    await openPage(serveConfiguration({ document: storedDocument(twoPanels()) }))

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 12, h: 4 }]))
    await userEvent.click(discard())

    expect(discardQuestion()).toHaveTextContent('Discard your unsaved changes to this page?')
    // Still editing, with the change still on the page.
    expect(saveLayout()).toBeInTheDocument()
    expect(placement('mem')).toEqual({ x: 0, y: 4, w: 12, h: 4 })
  })

  it('keeps the session and its changes on "Keep editing"', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 12, h: 4 }]))
    await userEvent.click(discard())
    await userEvent.click(keepEditing())

    expect(discardQuestion()).not.toBeInTheDocument()
    expect(discard()).toHaveFocus()
    expect(saveLayout()).toBeInTheDocument()
    expect(placement('mem')).toEqual({ x: 0, y: 4, w: 12, h: 4 })
    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it('ends in one click again once a change is dragged back', async () => {
    await openPage(serveConfiguration({ document: storedDocument(twoPanels()) }))

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 12, h: 4 }]))
    act(() => gridSubstitute.moved([{ id: 'mem', x: 6, y: 0, w: 6, h: 4 }]))
    await userEvent.click(discard())

    expect(editLayout()).toBeInTheDocument()
  })

  it('holds a reload or a closed tab only while the session holds changes', async () => {
    await openPage(serveConfiguration({ document: storedDocument(twoPanels()) }))
    expect(unloadIsHeld()).toBe(false)

    await userEvent.click(editLayout())
    expect(unloadIsHeld()).toBe(false)

    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 12, h: 4 }]))
    expect(unloadIsHeld()).toBe(true)

    await userEvent.click(discard())
    await userEvent.click(discardChanges())
    expect(unloadIsHeld()).toBe(false)
  })

  it('lets the page unload again once the changes are saved', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 12, h: 4 }]))
    await userEvent.click(saveLayout())

    await waitFor(() => expect(editLayout()).toBeInTheDocument())
    expect(unloadIsHeld()).toBe(false)
  })
})

describe('a save the server would not take', () => {
  it('says so and keeps the session open, so the work is still there to retry', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()), putStatus: 500 })
    await openPage(fetchMock)

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 12, h: 4 }]))
    await userEvent.click(saveLayout())

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/saving the dashboard configuration failed/i),
    )
    // Still editing, still holding the rearranged layout.
    expect(saveLayout()).toBeInTheDocument()
    expect(placement('mem')).toEqual({ x: 0, y: 4, w: 12, h: 4 })
  })
})

describe('a read-only instance', () => {
  it('cannot save what it lets the operator rearrange', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()), readOnly: true })
    await openPage(fetchMock)

    expect(screen.getByRole('alert')).toHaveTextContent(/dashboard is read-only/i)

    await userEvent.click(editLayout())
    act(() => gridSubstitute.moved([{ id: 'mem', x: 0, y: 4, w: 12, h: 4 }]))

    expect(saveLayout()).toBeDisabled()
    await userEvent.click(saveLayout())

    expect(configurationWrites(fetchMock)).toEqual([])
  })
})

describe('a page being edited holds still', () => {
  // The socket renders its first snapshot at once and batches the rest onto a
  // two-second flush, so every snapshot after the first needs the clock moved.
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function cpuReads(): string {
    return within(screen.getByRole('region', { name: 'CPU' }))
      .getByTestId('arc-value')
      .closest('svg')!
      .querySelector('text')!.textContent!
  }

  it('keeps rendering the snapshot it had, then catches up when the session ends', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })

    // Opened by hand rather than through `openPage`: waiting on a real clock
    // is the one thing a frozen clock cannot do. The configuration request goes
    // out with the mount effect, so there is nothing to wait *for* — only its
    // answer to settle.
    window.history.replaceState(null, '', '/pages/watch')
    render(<App />)
    await act(() => configurationResponse(fetchMock))
    await act(async () => {})

    receive(snapshot(37, 1000))

    expect(cpuReads()).toBe('37')

    fireEvent.click(editLayout())
    receive(snapshot(88, 2000))
    act(() => void vi.advanceTimersByTime(2000))

    // Still 37: a panel that redraws under the cursor is a panel that moves
    // while it is being aimed at.
    expect(cpuReads()).toBe('37')

    fireEvent.click(discard())

    expect(cpuReads()).toBe('88')
  })
})

describe('a page with no panels', () => {
  const noPanelsSentence = () => screen.queryByText('This page has no panels.')
  const addPanels = () => screen.getByRole('button', { name: 'Add panels' })
  const palette = () => screen.getByRole('region', { name: 'Panel palette' })

  it('says so and offers to add panels, instead of showing a black screen', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([]) })
    await openPage(fetchMock)

    expect(noPanelsSentence()).toBeInTheDocument()
    expect(addPanels()).toBeEnabled()
  })

  it('begins a session with the palette open, and a panel is two clicks away', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([]) })
    await openPage(fetchMock)

    await userEvent.click(addPanels())

    expect(saveLayout()).toBeInTheDocument()
    expect(gridSubstitute.acceptsLayoutChanges()).toBe(true)
    await userEvent.click(within(palette()).getByRole('button', { name: 'GPU Power' }))

    screen.getByRole('region', { name: 'GPU Power' })
    expect(noPanelsSentence()).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Panel palette' })).not.toBeInTheDocument()
  })

  it('points at the palette rather than offering to begin, once a session is open', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([]) })
    await openPage(fetchMock)
    await userEvent.click(editLayout())

    expect(noPanelsSentence()).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add panels' })).not.toBeInTheDocument()
    expect(screen.getByText(/Choose “Add panel” above/)).toBeInTheDocument()
    // The palette is the bar's own button, closed until it is asked for.
    expect(screen.queryByRole('region', { name: 'Panel palette' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add panel' })).toBeInTheDocument()
  })

  it('shows the same pointer when removing the last panel, and Undo takes it away again', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'cpu', type: 'cpu-utilization', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })
    await openPage(fetchMock)
    await userEvent.click(editLayout())
    expect(noPanelsSentence()).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Remove CPU' }))
    expect(noPanelsSentence()).toBeInTheDocument()
    expect(screen.getByText(/Choose “Add panel” above/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(noPanelsSentence()).not.toBeInTheDocument()
    screen.getByRole('region', { name: 'CPU' })
  })

  it('gives the reason instead of a dead button on a read-only instance', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([]), readOnly: true })
    await openPage(fetchMock)

    expect(noPanelsSentence()).toBeInTheDocument()
    expect(
      screen.getByText(/This dashboard is read-only, so panels cannot be added/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add panels' })).not.toBeInTheDocument()
  })

  it('says a wider window is needed when the page is stacked', async () => {
    // jsdom measures nothing, so the grid's container is told it is narrow.
    const original = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
      }
      observe() {
        this.callback(
          [{ contentRect: { width: 500, height: 600 } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        )
      }
      unobserve() {}
      disconnect() {}
    }
    try {
      const fetchMock = serveConfiguration({ document: storedDocument([]) })
      await openPage(fetchMock)

      expect(noPanelsSentence()).toBeInTheDocument()
      expect(screen.getByText('Adding panels needs a wider window.')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Add panels' })).not.toBeInTheDocument()
    } finally {
      globalThis.ResizeObserver = original
    }
  })

  it('shows nothing of the kind on a page that has panels', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await openPage(fetchMock)

    expect(noPanelsSentence()).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add panels' })).not.toBeInTheDocument()

    await userEvent.click(editLayout())
    expect(noPanelsSentence()).not.toBeInTheDocument()
  })
})
