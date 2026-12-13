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
import { PANEL_TYPE_IDS, defaultPanelTitle } from '../lib/dashboard/panels'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import type { GpuMetrics, MetricsSnapshot } from '../types/metrics'

// The palette and per-panel configuration through the application seam (#84):
// real routing, real configuration loading and saving over the fetch stub, real
// panels reading the real store, and the shared jsdom grid substitute standing
// in for the layout engine. What an operator adds, removes, renames, repoints
// and rewindows is asserted as they see it, and again after a save and a
// reload — the round trip is the whole point of a configuration.
substituteWebSocket()

vi.mock('@/components/charts/TimeSeriesChart', () => ({
  TimeSeriesChart: (props: { data?: Array<{ timestamp: number; value: number }> }) => {
    // The store serves 60 rows from the first snapshot on, so the spec reads
    // the row count, the live edge and the first row's stamp — not every
    // value. It lives in attributes, not text, so text assertions only ever
    // match what the panels themselves render.
    const rows = props.data ?? []
    return (
      <div
        data-testid="chart"
        data-rows={String(rows.length)}
        data-last={String(rows.at(-1)?.value ?? '')}
        data-first-ts={String(rows[0]?.timestamp ?? '')}
      />
    )
  },
}))

const GIB = 1_073_741_824

function storedDocument(panels: unknown[]): string {
  return JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [{ id: 'watch', name: 'Watch', panels }],
  })
}

/** One panel across the top half, leaving the rest of the page free. */
function onePanel(): unknown[] {
  return [{ id: 'cpu', type: 'cpu-utilization', geometry: { x: 0, y: 0, w: 6, h: 3 } }]
}

/** A page with no free cell at all. */
function fullPage(): unknown[] {
  return [{ id: 'cpu', type: 'cpu-utilization', geometry: { x: 0, y: 0, w: 12, h: 8 } }]
}

function gpu(index: number, utilization: number): GpuMetrics {
  return {
    index,
    name: `NVIDIA GB10 #${index}`,
    utilization_percent: utilization,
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
  }
}

/** A two-GPU host, so a pin has something to be pinned to. */
function snapshot(timestampMs: number, utilization = [10, 90]): MetricsSnapshot {
  const gpus = utilization.map((value, index) => gpu(index, value))

  return {
    timestamp_ms: timestampMs,
    gpu: gpus[0],
    gpus,
    cpu: { name: 'Grace CPU', aggregate_percent: 40, per_core: [{ id: 0, usage_percent: 7 }] },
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

/** Delivers a snapshot over the newest socket — a reloaded page opens its own. */
function receive(metrics: MetricsSnapshot) {
  act(() => MockWebSocket.instances.at(-1)!.receive(JSON.stringify(metrics)))
}

/** Opens the page at its own URL and settles the configuration it loads. */
async function openPage(fetchMock: FetchMock) {
  window.history.replaceState(null, '', '/pages/watch')
  render(<App />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
}

/**
 * Opens the page, delivers `metrics` if the spec needs a host to bind to, and
 * enters edit mode — which is where all of this lives.
 *
 * The snapshot arrives *before* edit mode by necessity: a page being edited
 * holds the last snapshot it had, so a page that entered edit mode having seen
 * none would hold nothing.
 */
async function editPage(fetchMock: FetchMock, metrics?: MetricsSnapshot) {
  await openPage(fetchMock)
  if (metrics) receive(metrics)
  await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
}

const palette = () => screen.getByRole('region', { name: 'Panel palette' })
/** The open settings dialog, named for its panel. */
const settings = () => screen.getByRole('dialog', { name: / settings$/ })
const noSettings = () => expect(screen.queryByRole('dialog', { name: / settings$/ })).toBeNull()
const saveLayout = () => screen.getByRole('button', { name: 'Save layout' })

async function openPalette() {
  await userEvent.click(screen.getByRole('button', { name: 'Add panel' }))
}

async function addPanelOfType(title: string) {
  await openPalette()
  await userEvent.click(within(palette()).getByRole('button', { name: title }))
}

async function configure(title: string) {
  await userEvent.click(screen.getByRole('button', { name: `Configure ${title}` }))
}

/** The panels of the one page in the single write the spec expects. */
function savedPanels(fetchMock: FetchMock): Array<Record<string, unknown>> {
  const writes = configurationWrites(fetchMock)
  expect(writes).toHaveLength(1)
  return JSON.parse(writes[0]).pages[0].panels
}

/** Saves, then re-opens the page against exactly what was written. */
async function saveAndReload(fetchMock: FetchMock): Promise<FetchMock> {
  await userEvent.click(saveLayout())
  await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))

  const reloaded = serveConfiguration({ document: configurationWrites(fetchMock)[0] })
  // The page being reloaded is the same page: unmount the first render, or
  // every assertion after this one matches two of everything.
  cleanup()
  gridSubstitute.reset()
  await openPage(reloaded)
  return reloaded
}

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the panel palette', () => {
  it('offers every panel type the dashboard can show', async () => {
    // Including the log panel, which is a panel here rather than a fixed
    // drawer. A palette that hid part of the vocabulary would make it
    // unreachable; that the whole of it renders is `panelRegistry.test`.
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await openPalette()

    for (const type of PANEL_TYPE_IDS) {
      expect(
        within(palette()).getByRole('button', { name: defaultPanelTitle(type) }),
        type,
      ).toBeInTheDocument()
    }
    within(palette()).getByRole('button', { name: 'Logs' })
  })

  it('groups the types under GPU, Host and Engine headings, each type once', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await openPalette()

    const groups = within(palette()).getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('aria-labelledby'))).not.toContain(null)
    expect(groups.map((g) => within(g).getByRole('heading').textContent)).toEqual([
      'GPU',
      'Host',
      'Engine',
    ])
    // The same 24 entries as the flat list had, none dropped or repeated.
    const entries = groups.flatMap((g) => within(g).getAllByRole('button'))
    expect(entries.map((b) => b.textContent)).toEqual(PANEL_TYPE_IDS.map(defaultPanelTitle))
    expect(within(palette()).getAllByRole('button')).toHaveLength(PANEL_TYPE_IDS.length)
    // Each group is named by its own heading.
    within(palette()).getByRole('group', { name: 'Host' })
  })

  it('adds a panel from within a group', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await openPalette()

    await userEvent.click(
      within(within(palette()).getByRole('group', { name: 'Engine' })).getByRole('button', {
        name: 'Latency',
      }),
    )

    expect(screen.queryByRole('region', { name: 'Panel palette' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Configure Latency' })).toBeInTheDocument()
  })

  it('is not offered while the page is only being read', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await openPage(fetchMock)

    expect(screen.queryByRole('button', { name: 'Add panel' })).not.toBeInTheDocument()
  })

  it('places the chosen panel in the first free slot', async () => {
    // Reading order: the top row is half taken, so the new panel goes beside
    // what is there rather than below it. No drag has to be aimed at anything.
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await addPanelOfType('GPU Power')

    screen.getByRole('region', { name: 'GPU Power' })
    expect(gridSubstitute.geometry().get('gpu-power')).toEqual({ x: 6, y: 0, w: 3, h: 3 })
  })

  it('closes once a panel is placed, so the page it landed on is visible', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await addPanelOfType('GPU Power')

    expect(screen.queryByRole('region', { name: 'Panel palette' })).not.toBeInTheDocument()
  })

  it('closes on Escape, and on a click anywhere off it', async () => {
    // It covers the page it is being added to, so it has to be dismissable
    // without choosing anything — both ways a reader expects of a popover.
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)

    await openPalette()
    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('region', { name: 'Panel palette' })).not.toBeInTheDocument()

    await openPalette()
    await userEvent.click(screen.getByRole('region', { name: 'CPU' }))

    expect(screen.queryByRole('region', { name: 'Panel palette' })).not.toBeInTheDocument()
    // Dismissing chose nothing: the page is the page it was.
    expect(screen.queryByRole('region', { name: 'GPU Power' })).not.toBeInTheDocument()
  })

  it('adds a second panel of a type without colliding with the first', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await addPanelOfType('GPU Power')
    await addPanelOfType('GPU Power')

    expect(gridSubstitute.geometry().get('gpu-power')).toEqual({ x: 6, y: 0, w: 3, h: 3 })
    expect(gridSubstitute.geometry().get('gpu-power-2')).toEqual({ x: 9, y: 0, w: 3, h: 3 })
  })

  it('says so, and adds nothing, when the page has no room', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(fullPage()) })
    await editPage(fetchMock)
    await addPanelOfType('GPU Power')

    expect(screen.getByRole('alert')).toHaveTextContent(/no room for .GPU Power./i)
    expect(screen.queryByRole('region', { name: 'GPU Power' })).not.toBeInTheDocument()
  })

  it('keeps an added panel only once the layout is saved', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await addPanelOfType('GPU Power')

    // Discarding is the undo: nothing was written, and the panel is gone.
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }))

    expect(configurationWrites(fetchMock)).toEqual([])
    expect(screen.queryByRole('region', { name: 'GPU Power' })).not.toBeInTheDocument()
  })

  it('writes the added panel, and a reload comes back to it', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await addPanelOfType('GPU Power')
    await saveAndReload(fetchMock)

    screen.getByRole('region', { name: 'GPU Power' })
    expect(gridSubstitute.geometry().get('gpu-power')).toEqual({ x: 6, y: 0, w: 3, h: 3 })
  })
})

describe('removing a panel', () => {
  it('takes it off the page, and the save writes it out of the document', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await configure('CPU')
    await userEvent.click(within(settings()).getByRole('button', { name: 'Remove panel' }))

    expect(screen.queryByRole('region', { name: 'CPU' })).not.toBeInTheDocument()
    // The settings had nothing left to configure and closed with the panel.
    noSettings()

    await saveAndReload(fetchMock)

    expect(screen.queryByRole('region', { name: 'CPU' })).not.toBeInTheDocument()
  })

  it('is one click on the frame’s X, and the save writes it out', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await userEvent.click(screen.getByRole('button', { name: 'Remove CPU' }))

    expect(screen.queryByRole('region', { name: 'CPU' })).not.toBeInTheDocument()

    await saveAndReload(fetchMock)

    expect(screen.queryByRole('region', { name: 'CPU' })).not.toBeInTheDocument()
  })

  it('offers the X only while the page is being edited', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await openPage(fetchMock)

    expect(screen.queryByRole('button', { name: 'Remove CPU' })).not.toBeInTheDocument()
  })
})

describe('a panel’s settings', () => {
  const gear = () => screen.getByRole('button', { name: 'Configure CPU' })

  it('open as a dialog named for the panel, with the title field ready to type in', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    expect(gear()).toHaveAttribute('aria-haspopup', 'dialog')
    expect(gear()).toHaveAttribute('aria-expanded', 'false')

    await configure('CPU')

    expect(screen.getByRole('dialog', { name: 'CPU settings' })).toBe(settings())
    expect(gear()).toHaveAttribute('aria-expanded', 'true')
    expect(within(settings()).getByLabelText('Title')).toHaveFocus()
    // Outside the panel, so nothing the panel clips can cut it off.
    expect(screen.getByRole('region', { name: 'CPU' }).contains(settings())).toBe(false)
  })

  it('close on Done, and the operator goes on from the gear', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await configure('CPU')
    await userEvent.click(within(settings()).getByRole('button', { name: 'Done' }))

    noSettings()
    expect(gear()).toHaveFocus()
    expect(gear()).toHaveAttribute('aria-expanded', 'false')
  })

  it('close on Escape, and the operator goes on from the gear', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await configure('CPU')
    await userEvent.type(within(settings()).getByLabelText('Title'), 'Load')
    await userEvent.keyboard('{Escape}')

    noSettings()
    // Closing is not undoing: what was typed is in the session, gear and all.
    screen.getByRole('region', { name: 'Load' })
    expect(screen.getByRole('button', { name: 'Configure Load' })).toHaveFocus()
  })

  it('close on a click anywhere off them, such as another panel’s X', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await addPanelOfType('GPU Power')
    await configure('CPU')
    await userEvent.click(screen.getByRole('button', { name: 'Remove GPU Power' }))

    noSettings()
    screen.getByRole('region', { name: 'CPU' })
  })

  it('are not open again when the next session begins', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await configure('CPU')
    // Discarded from the keyboard, so no pointer went down outside them.
    screen.getByRole('button', { name: 'Discard' }).focus()
    await userEvent.keyboard('{Enter}')
    noSettings()

    await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))

    noSettings()
    expect(gear()).toHaveAttribute('aria-expanded', 'false')
  })
})

describe('undoing a removal', () => {
  const undo = () => screen.getByRole('button', { name: 'Undo' })
  const removedLine = () => screen.queryByRole('status')

  /** A GPU panel beside the CPU one, so a pin has somewhere to point. */
  function twoPanels(): unknown[] {
    return [
      ...onePanel(),
      { id: 'power', type: 'gpu-power', geometry: { x: 6, y: 0, w: 3, h: 3 } },
    ]
  }

  it('names the removed panel in the edit bar and offers to put it back', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await userEvent.click(screen.getByRole('button', { name: 'Remove CPU' }))

    expect(removedLine()).toHaveTextContent('Removed “CPU”. Undo')
  })

  it('restores a renamed, pinned panel on its own cells, and the save keeps all of it', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await editPage(fetchMock, snapshot(1000, [10, 90]))
    await configure('GPU Power')
    await userEvent.type(within(settings()).getByLabelText('Title'), 'Node 3 power')
    await userEvent.selectOptions(within(settings()).getByLabelText('Source'), 'gpu:1')
    await userEvent.selectOptions(within(settings()).getByLabelText('Time window'), '15m')

    await userEvent.click(screen.getByRole('button', { name: 'Remove Node 3 power' }))
    expect(screen.queryByRole('region', { name: 'Node 3 power' })).not.toBeInTheDocument()
    await userEvent.click(undo())

    expect(screen.getByRole('region', { name: 'Node 3 power' })).toHaveTextContent('GPU 1')
    expect(gridSubstitute.geometry().get('power')).toEqual({ x: 6, y: 0, w: 3, h: 3 })
    expect(removedLine()).not.toBeInTheDocument()

    await userEvent.click(saveLayout())
    await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
    expect(savedPanels(fetchMock)[1]).toEqual({
      id: 'power',
      type: 'gpu-power',
      title: 'Node 3 power',
      geometry: { x: 6, y: 0, w: 3, h: 3 },
      binding: { kind: 'gpu', index: 1 },
      window: '15m',
    })
  })

  it('leaves the session unchanged, so Discard needs no second click', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await editPage(fetchMock)
    await userEvent.click(screen.getByRole('button', { name: 'Remove GPU Power' }))
    await userEvent.click(undo())
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))

    expect(screen.getByRole('button', { name: 'Edit layout' })).toBeInTheDocument()
    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it('puts back only the latest removal', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await editPage(fetchMock)
    await userEvent.click(screen.getByRole('button', { name: 'Remove GPU Power' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove CPU' }))

    expect(removedLine()).toHaveTextContent('Removed “CPU”. Undo')

    await userEvent.click(undo())

    screen.getByRole('region', { name: 'CPU' })
    expect(screen.queryByRole('region', { name: 'GPU Power' })).not.toBeInTheDocument()
    expect(removedLine()).not.toBeInTheDocument()
  })

  it('says why when the space it left has been filled', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await userEvent.click(screen.getByRole('button', { name: 'Remove CPU' }))
    await addPanelOfType('GPU Power')
    act(() => gridSubstitute.moved([{ id: 'gpu-power', x: 0, y: 0, w: 12, h: 8 }]))
    await userEvent.click(undo())

    expect(screen.getByRole('alert')).toHaveTextContent('No room for “CPU” on this page')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'It needs an empty area 6 columns wide and 3 rows tall',
    )
    expect(screen.queryByRole('region', { name: 'CPU' })).not.toBeInTheDocument()
  })

  it('is gone once the layout is saved', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await editPage(fetchMock)
    await userEvent.click(screen.getByRole('button', { name: 'Remove CPU' }))
    await userEvent.click(saveLayout())
    await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
    await userEvent.click(await screen.findByRole('button', { name: 'Edit layout' }))

    expect(removedLine()).not.toBeInTheDocument()
  })

  it('is gone once the session is discarded', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(twoPanels()) })
    await editPage(fetchMock)
    await userEvent.click(screen.getByRole('button', { name: 'Remove CPU' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))

    expect(removedLine()).not.toBeInTheDocument()
    screen.getByRole('region', { name: 'CPU' })
  })
})

describe('a refusal', () => {
  const alert = () => screen.queryByRole('alert')

  /**
   * A full page whose bottom rows are a 3×3 Memory panel beside a 9×3 CPU one:
   * removing Memory frees room for a GPU Power panel (3×3) and none for Logs
   * (6×4).
   */
  function fullWithSmallGap(): unknown[] {
    return [
      { id: 'disk', type: 'disk-io', geometry: { x: 0, y: 0, w: 12, h: 5 } },
      { id: 'memory', type: 'memory', geometry: { x: 0, y: 5, w: 3, h: 3 } },
      { id: 'cpu', type: 'cpu-utilization', geometry: { x: 3, y: 5, w: 9, h: 3 } },
    ]
  }

  it('names the size the panel needs', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(fullPage()) })
    await editPage(fetchMock)
    await addPanelOfType('Logs')

    expect(alert()).toHaveTextContent(
      'No room for “Logs” on this page. It needs an empty area 6 columns wide and 4 rows tall, ' +
        'and there is none that size — remove a panel, or make one smaller, and add it again.',
    )
  })

  it('gives way to the Undo line once a panel is removed', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(fullPage()) })
    await editPage(fetchMock)
    await addPanelOfType('GPU Power')
    await userEvent.click(screen.getByRole('button', { name: 'Remove CPU' }))

    expect(alert()).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Removed “CPU”. Undo')
  })

  it('is cleared by an addition that fits', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(fullWithSmallGap()) })
    await editPage(fetchMock)
    await userEvent.click(screen.getByRole('button', { name: 'Remove Memory' }))
    await addPanelOfType('Logs')

    // The space Memory left is 3×3, too small for Logs and no smaller than the
    // page needs for GPU Power.
    expect(alert()).toHaveTextContent('No room for “Logs”')

    await addPanelOfType('GPU Power')

    expect(alert()).not.toBeInTheDocument()
    expect(gridSubstitute.geometry().get('gpu-power')).toEqual({ x: 0, y: 5, w: 3, h: 3 })
  })

  it('is cleared by an Undo that puts the panel back', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(fullWithSmallGap()) })
    await editPage(fetchMock)
    await userEvent.click(screen.getByRole('button', { name: 'Remove Memory' }))
    await addPanelOfType('Logs')
    // The refusal stands in the Undo line's place, so it carries the way back.
    expect(alert()).toHaveTextContent('No room for “Logs”')

    await userEvent.click(within(alert()!).getByRole('button', { name: 'Undo removing “Memory”' }))

    expect(alert()).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    screen.getByRole('region', { name: 'Memory' })
  })

  it('is not given when the space a removal freed is big enough', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'disk', type: 'disk-io', geometry: { x: 0, y: 0, w: 12, h: 4 } },
        { id: 'memory', type: 'memory', geometry: { x: 0, y: 4, w: 6, h: 4 } },
        { id: 'cpu', type: 'cpu-utilization', geometry: { x: 6, y: 4, w: 6, h: 4 } },
      ]),
    })
    await editPage(fetchMock)
    await addPanelOfType('Logs')
    expect(alert()).toHaveTextContent('No room for “Logs”')

    await userEvent.click(screen.getByRole('button', { name: 'Remove Memory' }))
    await addPanelOfType('Logs')

    expect(alert()).not.toBeInTheDocument()
    expect(gridSubstitute.geometry().get('logs')).toEqual({ x: 0, y: 4, w: 6, h: 4 })
  })
})

describe('renaming a panel', () => {
  it('puts the operator’s own words in the header, and keeps them', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await configure('CPU')
    await userEvent.type(within(settings()).getByLabelText('Title'), 'CPU load, node 3')

    screen.getByRole('region', { name: 'CPU load, node 3' })

    await saveAndReload(fetchMock)

    screen.getByRole('region', { name: 'CPU load, node 3' })
  })

  it('goes back to the panel type’s own title when the name is cleared', async () => {
    const named = [{ ...(onePanel()[0] as object), title: 'CPU load, node 3' }]
    const fetchMock = serveConfiguration({ document: storedDocument(named) })
    await editPage(fetchMock)
    await configure('CPU load, node 3')
    await userEvent.clear(within(settings()).getByLabelText('Title'))

    screen.getByRole('region', { name: 'CPU' })

    await userEvent.click(saveLayout())
    await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
    // Absent rather than empty: the document says "never renamed", so a
    // reworded default reaches this panel later.
    expect(savedPanels(fetchMock)[0]).not.toHaveProperty('title')
  })
})

describe('pinning a panel to one target', () => {
  const gpuPanel = () => screen.getByRole('region', { name: 'GPU Utilization' })

  /** A GPU panel that follows the page, on a page of its own. */
  function followingGpuPanel(): unknown[] {
    return [{ id: 'util', type: 'gpu-utilization', geometry: { x: 0, y: 0, w: 6, h: 3 } }]
  }

  it('shows the pinned GPU’s numbers under the pinned GPU’s name', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(followingGpuPanel()) })
    await editPage(fetchMock, snapshot(1000, [10, 90]))

    // Following the page, which starts on the primary GPU.
    expect(gpuPanel()).toHaveTextContent('10')

    await configure('GPU Utilization')
    await userEvent.selectOptions(within(settings()).getByLabelText('Source'), 'gpu:1')

    expect(gpuPanel()).toHaveTextContent('90')
    expect(gpuPanel()).toHaveTextContent('GPU 1')
  })

  it('keeps the pin across a save and a reload', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(followingGpuPanel()) })
    await editPage(fetchMock, snapshot(1000, [10, 90]))
    await configure('GPU Utilization')
    await userEvent.selectOptions(within(settings()).getByLabelText('Source'), 'gpu:1')

    await saveAndReload(fetchMock)
    receive(snapshot(2000, [10, 90]))

    expect(gpuPanel()).toHaveTextContent('90')
  })

  it('puts a pinned panel back to following the page', async () => {
    const pinned = [
      { ...(followingGpuPanel()[0] as object), binding: { kind: 'gpu', index: 1 } },
    ]
    const fetchMock = serveConfiguration({ document: storedDocument(pinned) })
    await editPage(fetchMock, snapshot(1000, [10, 90]))

    expect(gpuPanel()).toHaveTextContent('90')

    await configure('GPU Utilization')
    await userEvent.selectOptions(within(settings()).getByLabelText('Source'), 'follow')

    expect(gpuPanel()).toHaveTextContent('10')
  })

  it('is how a binding that could not be read is repaired', async () => {
    // A hand-edited file, or a truncated write. The panel says it needs
    // repointing rather than quietly showing the page's selection under a
    // title that may name the target it lost.
    const broken = [{ ...(followingGpuPanel()[0] as object), binding: { kind: 'nonsense' } }]
    const fetchMock = serveConfiguration({ document: storedDocument(broken) })
    await editPage(fetchMock, snapshot(1000, [10, 90]))

    expect(gpuPanel()).not.toHaveTextContent('10')

    await configure('GPU Utilization')
    await userEvent.selectOptions(within(settings()).getByLabelText('Source'), 'gpu:0')

    expect(gpuPanel()).toHaveTextContent('10')
  })

  it('offers nothing to pin on a panel that covers the whole host', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock, snapshot(1000))
    await configure('CPU')

    expect(within(settings()).queryByLabelText('Source')).not.toBeInTheDocument()
  })
})

describe('a panel’s own time window', () => {
  function gpuPanels(): unknown[] {
    return [
      { id: 'a', type: 'gpu-utilization', geometry: { x: 0, y: 0, w: 6, h: 3 }, window: '5m' },
      { id: 'b', type: 'gpu-utilization', geometry: { x: 6, y: 0, w: 6, h: 3 }, window: '15m' },
    ]
  }

  it('is written for that panel alone', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await addPanelOfType('GPU Power')
    await configure('GPU Power')
    await userEvent.selectOptions(within(settings()).getByLabelText('Time window'), '15m')
    await userEvent.click(saveLayout())

    await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
    expect(savedPanels(fetchMock).map((panel) => panel.window)).toEqual(['5m', '15m'])
  })

  it('gives two panels on one page charts of the same series at different widths', async () => {
    // The window picks the bucket width, not the retention: both panels read
    // the same 60 rows with the same live edge, but a closed slot is stamped
    // at its own width's boundary, so the two panels' first rows disagree.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const fetchMock = serveConfiguration({ document: storedDocument(gpuPanels()) })
    await openPage(fetchMock)

    receive(snapshot(1000, [11, 90]))
    act(() => {
      MockWebSocket.instances.at(-1)!.receive(JSON.stringify(snapshot(601_000, [22, 90])))
      vi.advanceTimersByTime(2000)
    })

    const [fiveMin, fifteenMin] = screen.getAllByTestId('chart')
    for (const chart of [fiveMin, fifteenMin]) {
      expect(chart).toHaveAttribute('data-rows', '60')
      expect(chart).toHaveAttribute('data-last', '22')
    }
    expect(fiveMin.getAttribute('data-first-ts')).not.toBe(fifteenMin.getAttribute('data-first-ts'))
  })

  it('is not offered on a panel whose rendering has no window to cover', async () => {
    // A log tail shows whatever the engine last printed; a window here would
    // be a control that changes nothing.
    const fetchMock = serveConfiguration({ document: storedDocument(onePanel()) })
    await editPage(fetchMock)
    await addPanelOfType('Logs')
    await configure('Logs')

    expect(within(settings()).queryByLabelText('Time window')).not.toBeInTheDocument()
    // Its engine binding is still configurable, because logs bind like any
    // other engine panel.
    within(settings()).getByLabelText('Source')
  })
})
