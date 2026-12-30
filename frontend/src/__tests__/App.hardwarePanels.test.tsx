import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import App from '../App'
import {
  configurationResponse,
  serveConfiguration,
  type FetchMock,
} from '../test/configurationServer'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import type { GpuEventData, GpuMetrics, MetricsSnapshot } from '../types/metrics'

// The hardware panels through the application seam (#80): real routing, real
// configuration loading, real registry, store and subscriptions, with the
// snapshot arriving over the substituted metrics socket — the same seam the
// store spec uses. The plot is substituted so the series a panel requested is
// assertable; everything the panels themselves render (values, units, sources,
// notices) is asserted as the operator sees it.
substituteWebSocket()

vi.mock('@/components/charts/TrendPlot', () => import('@/test/trendPlot'))

const GIB = 1_073_741_824
const MIB = 1_048_576
const KIB = 1024

/** A stored page holding panels; binding omitted means `follow`. */
function storedDocument(panels: unknown[]): string {
  return JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [{ id: 'hw', name: 'Hardware', panels }],
  })
}

/** All eight hardware panels, tiled inside the 12×8 grid. */
function allHardwarePanels(): unknown[] {
  return [
    { id: 'util', type: 'gpu-utilization', geometry: { x: 0, y: 0, w: 3, h: 3 } },
    { id: 'temp', type: 'gpu-temperature', geometry: { x: 3, y: 0, w: 3, h: 3 } },
    { id: 'power', type: 'gpu-power', geometry: { x: 6, y: 0, w: 3, h: 3 } },
    { id: 'clock', type: 'gpu-clock', geometry: { x: 9, y: 0, w: 3, h: 3 } },
    { id: 'cpu', type: 'cpu-utilization', geometry: { x: 0, y: 3, w: 3, h: 3 } },
    { id: 'mem', type: 'memory', geometry: { x: 3, y: 3, w: 3, h: 3 } },
    { id: 'disk', type: 'disk-io', geometry: { x: 6, y: 3, w: 3, h: 3 } },
    { id: 'net', type: 'network-io', geometry: { x: 9, y: 3, w: 3, h: 3 } },
  ]
}

function makeGpu(index: number, overrides: Partial<GpuMetrics> = {}): GpuMetrics {
  return {
    index,
    name: `NVIDIA Alpha ${index}`,
    utilization_percent: 76,
    memory_total_bytes: 48 * GIB,
    memory_used_bytes: 24 * GIB,
    temperature_celsius: 61,
    power_watts: 220,
    power_limit_watts: 300,
    clock_graphics_mhz: 2100,
    clock_sm_mhz: 2100,
    clock_memory_mhz: 9000,
    fan_speed_percent: 30,
    pcie_rx_bytes_per_sec: 6 * MIB,
    pcie_tx_bytes_per_sec: 1.5 * MIB,
    ...overrides,
  }
}

function makeSnapshot(
  ts: number,
  gpus?: GpuMetrics[],
  gpuEvents: GpuEventData[] = [],
): MetricsSnapshot {
  return {
    timestamp_ms: ts,
    gpu: gpus?.[0] ?? makeGpu(0),
    ...(gpus ? { gpus } : {}),
    cpu: {
      name: 'Grace CPU',
      aggregate_percent: 25,
      per_core: [
        { id: 0, usage_percent: 10 },
        { id: 1, usage_percent: 95 },
      ],
    },
    memory: {
      total_bytes: 128 * GIB,
      display_total_bytes: 128 * GIB,
      used_bytes: 64 * GIB,
      available_bytes: 64 * GIB,
      cached_bytes: 8 * GIB,
      swap_total_bytes: 0,
      swap_used_bytes: 0,
      pressure_some_avg10_percent: 0,
      gpu_estimated_bytes: 24 * GIB,
      gpu_memory_total_bytes: null,
      gpu_memory_used_bytes: null,
      is_unified: true,
    },
    disk: { name: 'nvme0n1', read_bytes_per_sec: 12 * MIB, write_bytes_per_sec: 3.5 * MIB },
    network: { name: 'enp1s0', rx_bytes_per_sec: 900 * KIB, tx_bytes_per_sec: 2 * MIB },
    engines: [],
    gpu_events: gpuEvents,
  }
}

function visit(pathname: string) {
  window.history.replaceState(null, '', pathname)
}

async function configurationSettles(fetchMock: FetchMock) {
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
}

/** The metrics socket delivers one snapshot; the first frame flushes at once. */
function receive(snapshot: MetricsSnapshot) {
  act(() => MockWebSocket.instances[0].receive(JSON.stringify(snapshot)))
}

function region(name: string): HTMLElement {
  return screen.getByRole('region', { name })
}

/** The panel's value itself, not a number of its scale or its window. */
function reads(name: string): string | null {
  return region(name).querySelector('b')!.textContent
}

/** The values a panel's plot draws for one of its series. */
function charted(panel: HTMLElement, series: string): string | null {
  return within(panel).getByTestId(`chart-series-${series}`).getAttribute('data-values')
}

beforeEach(() => {
  MockWebSocket.instances = []
  visit('/pages/hw')
})

describe('the hardware panels on a grid page', () => {
  it('renders every hardware metric from the live snapshot', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(allHardwarePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000))

    // The four GPU panels show the primary GPU's current values.
    expect(within(region('GPU utilization')).getByText('76')).toBeInTheDocument()
    expect(within(region('GPU temperature')).getByText('61')).toBeInTheDocument()
    expect(within(region('GPU power')).getByText('220')).toBeInTheDocument()
    expect(within(region('GPU clock')).getByText('2,100')).toBeInTheDocument()

    expect(within(region('CPU utilization')).getByText('25')).toBeInTheDocument()

    // Memory: what is used of the pool, stacked from the product's parts.
    const memory = region('Memory')
    expect(within(memory).getByText('64.0')).toBeInTheDocument()
    expect(charted(memory, 'GPU')).toBe(`${24 * GIB}`)
    expect(charted(memory, 'CPU')).toBe(`${40 * GIB}`)
    expect(charted(memory, 'Cache')).toBe(`${8 * GIB}`)

    // Disk and network: the current rate pairs, each with its unit.
    expect(region('Disk I/O')).toHaveTextContent(/Read\s*12\.0\s*MB\/s\s*Write\s*3\.5\s*MB\/s/)
    expect(region('Network')).toHaveTextContent(/RX\s*900\.0\s*KB\/s\s*TX\s*2\.0\s*MB\/s/)

    // Every one of the eight is implemented — no slot-keeping placeholders.
    expect(screen.queryByText('This panel is not available yet.')).not.toBeInTheDocument()
  })

  describe('swap and memory pressure', () => {
    const show = async (memory: Partial<MetricsSnapshot['memory']>, panel: object = {}) => {
      const fetchMock = serveConfiguration({
        document: storedDocument([
          { id: 'mem', type: 'memory', geometry: { x: 0, y: 0, w: 6, h: 4 }, ...panel },
        ]),
      })
      render(<App />)
      await configurationSettles(fetchMock)
      const snapshot = makeSnapshot(1000)
      receive({ ...snapshot, memory: { ...snapshot.memory, ...memory } })
      return region('Memory')
    }
    const swap = { swap_total_bytes: 16 * GIB, swap_used_bytes: 1.5 * GIB }

    it('stand under the plot of the Memory panel', async () => {
      const memory = await show({ ...swap, pressure_some_avg10_percent: 0.04 })
      expect(memory).toHaveTextContent(/Swap\s*1\.5\s*GB\s*Pressure\s*0\.04\s*%/)
    })

    it('have a row each in its table, with the size of the swap', async () => {
      const memory = await show(
        { ...swap, pressure_some_avg10_percent: 0.04 },
        { form: 'table', series: ['swap', 'pressure'] },
      )
      expect(within(memory).getByRole('row', { name: /Swap/ })).toHaveTextContent('1.5 GB / 16.0 GB')
      expect(within(memory).getByRole('row', { name: /Pressure/ })).toHaveTextContent(/0\.04\s*%/)
    })

    it('read 0.00 % while no task waits for memory', async () => {
      const memory = await show({ pressure_some_avg10_percent: 0 })
      expect(memory).toHaveTextContent(/Pressure\s*0\.00\s*%/)
      expect(memory).not.toHaveTextContent(/unavailable/i)
    })

    it.each(['stacked', 'table', 'figure'])(
      'read unavailable, and not zero, where the kernel does not report the pressure: %s',
      async (form) => {
        const memory = await show(
          { ...swap, pressure_some_avg10_percent: null },
          { form, series: ['gpu', 'cpu', 'pressure'] },
        )
        expect(memory).toHaveTextContent(/Pressure\s*unavailable/)
        expect(memory).not.toHaveTextContent(/Pressure\s*0/)
        expect(memory).not.toHaveTextContent(/not reported/i)
      },
    )

    it('say so in place of a panel that shows the pressure alone', async () => {
      const memory = await show({ pressure_some_avg10_percent: null }, { series: ['pressure'] })
      expect(within(memory).getByText('Unavailable')).toBeInTheDocument()
      expect(within(memory).getByText('This host does not report Pressure.')).toBeInTheDocument()
    })
  })

  it('names the hardware each panel is reading', async () => {
    // "76%" without saying what is at 76% is only useful to someone who
    // already knows the machine — and on a host with several GPUs, or a
    // machine an operator does not administer, nobody does.
    const fetchMock = serveConfiguration({ document: storedDocument(allHardwarePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000))

    for (const panel of ['GPU utilization', 'GPU temperature', 'GPU power', 'GPU clock']) {
      expect(within(region(panel)).getByText('NVIDIA Alpha 0'), panel).toBeInTheDocument()
    }
    expect(within(region('CPU utilization')).getByText('Grace CPU')).toBeInTheDocument()
    // The memory pool's size stands in for a device name, and says whether the
    // GPU is drawing from the same pool.
    expect(within(region('Memory')).getByText('128 GB unified')).toBeInTheDocument()
    expect(within(region('Disk I/O')).getByText('nvme0n1')).toBeInTheDocument()
    expect(within(region('Network')).getByText('enp1s0')).toBeInTheDocument()

    // In the header, under the name of the metric — not buried in the body,
    // where it would read as another value.
    const cpu = region('CPU utilization')
    expect(within(cpu).getByRole('heading', { name: 'CPU utilization' }).parentElement).toContainElement(
      within(cpu).getByText('Grace CPU'),
    )
  })

  it('names the GPU a pinned panel actually resolved to, not the primary one', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'pinned',
          type: 'gpu-utilization',
          binding: { kind: 'gpu', index: 1 },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeGpu(0), makeGpu(1, { name: 'NVIDIA Beta 1' })]))

    expect(region('GPU utilization')).toHaveTextContent('NVIDIA Beta 1')
  })

  it('waits quietly before the first snapshot, then fills in when it arrives', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(allHardwarePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)

    // Every panel keeps its slot and says it is waiting — nothing crashes on a
    // metrics-null first render.
    expect(screen.getAllByText('Waiting for metrics')).toHaveLength(8)

    // The first snapshot must not trip the changed-hook-count trap.
    receive(makeSnapshot(1000))
    expect(screen.queryByText('Waiting for metrics')).not.toBeInTheDocument()
    expect(within(region('GPU utilization')).getByText('76')).toBeInTheDocument()
  })

  it('serves a pinned GPU panel from that GPU’s own series on a multi-GPU host', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'following', type: 'gpu-utilization', geometry: { x: 0, y: 0, w: 6, h: 4 } },
        {
          id: 'pinned',
          type: 'gpu-utilization',
          title: 'Second GPU',
          binding: { kind: 'gpu', index: 1 },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeGpu(0, { utilization_percent: 11 }),
        makeGpu(1, { utilization_percent: 77 }),
      ]),
    )

    // The following panel resolves to the primary GPU; the pinned one to GPU 1
    // — both value and chart series, so the label and the data agree.
    const following = region('GPU utilization')
    expect(within(following).getByText('11')).toBeInTheDocument()
    expect(charted(following, 'GPU utilization')).toBe('11')

    const pinned = region('Second GPU')
    expect(within(pinned).getByText('77')).toBeInTheDocument()
    expect(charted(pinned, 'GPU utilization')).toBe('77')

    // With several GPUs, each panel names the one it shows.
    expect(within(following).getByText(/^GPU 0\b/)).toBeInTheDocument()
    expect(within(pinned).getByText(/^GPU 1\b/)).toBeInTheDocument()
  })

  it('keeps the slot of a panel pinned to a GPU the host does not have, naming it', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'gone',
          type: 'gpu-temperature',
          binding: { kind: 'gpu', index: 3 },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
        { id: 'mem', type: 'memory', geometry: { x: 6, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000))

    // The missing target is named, never silently substituted — and the
    // neighbor still renders, so the page did not break.
    expect(
      within(region('GPU temperature')).getByText('GPU 3 is not on this host. Pick another source in the panel settings.'),
    ).toBeInTheDocument()
    expect(within(region('Memory')).getByText('64.0')).toBeInTheDocument()
  })
})

// The four hardware types the palette offered and no build rendered (#110),
// through the same seam as the eight above. They are grouped apart because the
// eight are #80's block and these round it out — nothing about the seam differs.
describe('the hardware panels the palette offered before anything rendered them', () => {
  /** All four, tiled inside the 12×8 grid. */
  function remainingHardwarePanels(): unknown[] {
    return [
      { id: 'vram', type: 'gpu-memory', geometry: { x: 0, y: 0, w: 3, h: 4 } },
      { id: 'fan', type: 'gpu-fan', geometry: { x: 3, y: 0, w: 3, h: 4 } },
      { id: 'events', type: 'gpu-events', geometry: { x: 6, y: 0, w: 6, h: 4 } },
      { id: 'cores', type: 'cpu-cores', geometry: { x: 0, y: 4, w: 6, h: 4 } },
    ]
  }

  const THROTTLING: GpuEventData = {
    timestamp_ms: 1000,
    gpu_index: 0,
    event_type: 'thermal',
    detail: 'Thermal throttling active',
  }

  it('renders every one of them from the live snapshot', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(remainingHardwarePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, undefined, [THROTTLING]))

    // VRAM: the used share, and the two figures it is a share of — a
    // percentage alone does not say whether the next model fits.
    const vram = region('GPU memory')
    expect(reads('GPU memory')).toBe('50')
    expect(within(vram).getByText(/24\.0 GB \/ 48\.0 GB/)).toBeInTheDocument()

    // Fan: the speed as a percentage of its maximum.
    expect(within(region('GPU fan')).getByText('30')).toBeInTheDocument()

    // Events: what the driver reported, how serious, and how long ago.
    const events = region('GPU events')
    expect(within(events).getByText('Thermal throttling active')).toBeInTheDocument()
    expect(within(events).getByText('Thermal')).toBeInTheDocument()
    expect(within(events).getByRole('cell', { name: '0s' })).toBeInTheDocument()

    // Cores: every core's own load, not just the aggregate, under the busiest
    // one's.
    const cores = region('CPU cores')
    expect(within(cores).getByText(/^Busiest of 2\b/)).toBeInTheDocument()
    expect(within(cores).getByText('95')).toBeInTheDocument()
    expect(charted(cores, 'Core 0')).toBe('10')
    expect(charted(cores, 'Core 1')).toBe('95')

    // All four are implemented — no slot-keeping placeholders left.
    expect(screen.queryByText('This panel is not available yet.')).not.toBeInTheDocument()
  })

  it('names the hardware each of them is reading', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(remainingHardwarePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, undefined, [THROTTLING]))

    for (const panel of ['GPU memory', 'GPU fan', 'GPU events']) {
      expect(within(region(panel)).getByText('NVIDIA Alpha 0'), panel).toBeInTheDocument()
    }
    expect(region('CPU cores')).toHaveTextContent('Grace CPU')
  })

  it('waits quietly before the first snapshot, then fills in when it arrives', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(remainingHardwarePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)

    // Every one keeps its slot; none crashes on a metrics-null first render.
    expect(screen.getAllByText('Waiting for metrics')).toHaveLength(4)

    // The first snapshot must not trip the changed-hook-count trap.
    receive(makeSnapshot(1000, undefined, [THROTTLING]))
    expect(screen.queryByText('Waiting for metrics')).not.toBeInTheDocument()
    expect(reads('GPU memory')).toBe('50')
  })

  it('says so rather than drawing a zero when the device reports neither', async () => {
    // The unified-memory SoCs: NVML has no device pool and no fan for them, so
    // a gauge at 0% would report hardware that is not there.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'vram', type: 'gpu-memory', geometry: { x: 0, y: 0, w: 6, h: 4 } },
        { id: 'fan', type: 'gpu-fan', geometry: { x: 6, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeGpu(0, { memory_total_bytes: null, memory_used_bytes: null, fan_speed_percent: null }),
      ]),
    )

    expect(
      within(region('GPU memory')).getByText('This GPU does not report its own memory pool.'),
    ).toBeInTheDocument()
    expect(within(region('GPU fan')).getByText('This GPU has no fan to report.')).toBeInTheDocument()
  })

  it('says so rather than drawing a zero when the GPU reports no utilization, temperature or power', async () => {
    // NVML missing or an out-of-range index: the backend sends an all-null GPU.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'util', type: 'gpu-utilization', geometry: { x: 0, y: 0, w: 4, h: 4 } },
        { id: 'temp', type: 'gpu-temperature', geometry: { x: 4, y: 0, w: 4, h: 4 } },
        { id: 'power', type: 'gpu-power', geometry: { x: 8, y: 0, w: 4, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    expect(screen.getAllByText('Waiting for metrics')).toHaveLength(3)

    receive(
      makeSnapshot(1000, [
        makeGpu(0, { utilization_percent: null, temperature_celsius: null, power_watts: null }),
      ]),
    )

    for (const [panel, notice] of [
      ['GPU utilization', 'This GPU does not report its utilization.'],
      ['GPU temperature', 'This GPU does not report its temperature.'],
      ['GPU power', 'This GPU does not report its power draw.'],
    ]) {
      expect(within(region(panel)).getByText(notice)).toBeInTheDocument()
      expect(within(region(panel)).queryByText('0'), panel).not.toBeInTheDocument()
    }
  })

  it('shows each GPU only its own events, and keeps a pin to a GPU that is gone', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'first', type: 'gpu-events', geometry: { x: 0, y: 0, w: 4, h: 4 } },
        {
          id: 'second',
          type: 'gpu-events',
          title: 'Second GPU events',
          binding: { kind: 'gpu', index: 1 },
          geometry: { x: 4, y: 0, w: 4, h: 4 },
        },
        {
          id: 'gone',
          type: 'gpu-events',
          title: 'Absent GPU events',
          binding: { kind: 'gpu', index: 3 },
          geometry: { x: 8, y: 0, w: 4, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [makeGpu(0), makeGpu(1, { name: 'NVIDIA Beta 1' })], [
        THROTTLING,
        { timestamp_ms: 1000, gpu_index: 1, event_type: 'power_brake', detail: 'Power brake engaged' },
      ]),
    )

    // Each panel shows the events of the GPU it resolved to — never the
    // neighbour's, which would read as this GPU throttling.
    const first = region('GPU events')
    expect(within(first).getByText('Thermal throttling active')).toBeInTheDocument()
    expect(within(first).queryByText('Power brake engaged')).not.toBeInTheDocument()

    const second = region('Second GPU events')
    expect(within(second).getByText('Power brake engaged')).toBeInTheDocument()
    expect(within(second).queryByText('Thermal throttling active')).not.toBeInTheDocument()

    // The pinned-but-absent GPU keeps its slot and names what it lost.
    expect(
      within(region('Absent GPU events')).getByText('GPU 3 is not on this host. Pick another source in the panel settings.'),
    ).toBeInTheDocument()
  })

  it('says the window was quiet rather than showing an empty list', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'events', type: 'gpu-events', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000))

    // A healthy GPU reports nothing, which is the common case and has to read
    // as good news rather than as a panel that failed to load.
    expect(
      within(region('GPU events')).getByText('Nothing reported in the last 5 minutes.'),
    ).toBeInTheDocument()
  })

  it('says so when the host reports no per-core load', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'cores', type: 'cpu-cores', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })
    const snapshot = makeSnapshot(1000)

    render(<App />)
    await configurationSettles(fetchMock)
    receive({ ...snapshot, cpu: { ...snapshot.cpu, per_core: [] } })

    expect(
      within(region('CPU cores')).getByText('This host reports no per-core load.'),
    ).toBeInTheDocument()
  })
})

// The GPU PCIe panel (#98): the disk/network I/O shape, bound to one GPU.
describe('the GPU PCIe panel', () => {
  function pciePanel(extra: Record<string, unknown> = {}): unknown {
    return { id: 'pcie', type: 'gpu-pcie', geometry: { x: 0, y: 0, w: 6, h: 4 }, ...extra }
  }

  it('shows both rates like the network panel and charts them', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([pciePanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000))

    const pcie = region('GPU PCIe')
    expect(pcie).toHaveTextContent(/RX\s*6\.0\s*MB\/s\s*TX\s*1\.5\s*MB\/s/)
    expect(within(pcie).getByText('NVIDIA Alpha 0')).toBeInTheDocument()

    // Each direction as the wire value. Their sum is one of the panel's
    // series to choose, not a third line nobody asked for.
    expect(within(pcie).getByTestId('chart-series-RX')).toHaveAttribute('data-values', `${6 * MIB}`)
    expect(within(pcie).getByTestId('chart-series-TX')).toHaveAttribute(
      'data-values',
      `${1.5 * MIB}`,
    )
    expect(within(pcie).queryByTestId('chart-series-Total')).not.toBeInTheDocument()
  })

  it('waits quietly before the first snapshot', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([pciePanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)

    expect(screen.getByText('Waiting for metrics')).toBeInTheDocument()

    // The first snapshot must not trip the changed-hook-count trap.
    receive(makeSnapshot(1000))
    expect(within(region('GPU PCIe')).getByText('6.0')).toBeInTheDocument()
  })

  it('says so rather than drawing zeros on a GPU with no PCIe link', async () => {
    // The unified-memory SoCs: the GB10 sits on the die, and NVML answers
    // NotSupported for its bus counters. A pair of 0 B/s lines would report a
    // link that is not there.
    const fetchMock = serveConfiguration({ document: storedDocument([pciePanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [makeGpu(0, { pcie_rx_bytes_per_sec: null, pcie_tx_bytes_per_sec: null })]),
    )

    const pcie = region('GPU PCIe')
    expect(within(pcie).getByText('This GPU has no PCIe link to report.')).toBeInTheDocument()
    expect(within(pcie).queryByText('0 B/s')).not.toBeInTheDocument()
    expect(within(pcie).queryByTestId('chart')).not.toBeInTheDocument()
  })

  it('charts each GPU’s own traffic when two panels are pinned to different GPUs', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        pciePanel(),
        {
          id: 'pinned',
          type: 'gpu-pcie',
          title: 'Second GPU PCIe',
          binding: { kind: 'gpu', index: 1 },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeGpu(0, { pcie_rx_bytes_per_sec: 1 * MIB, pcie_tx_bytes_per_sec: 2 * MIB }),
        makeGpu(1, { pcie_rx_bytes_per_sec: 3 * MIB, pcie_tx_bytes_per_sec: 4 * MIB }),
      ]),
    )

    // The following panel resolves to the primary GPU, the pinned one to
    // GPU 1 — value and chart series alike, so the label and data agree.
    const following = region('GPU PCIe')
    expect(within(following).getByText('1.0')).toBeInTheDocument()
    expect(within(following).getByText('2.0')).toBeInTheDocument()
    expect(within(following).getByTestId('chart-series-RX')).toHaveAttribute('data-values', `${MIB}`)
    expect(within(following).getByText(/^GPU 0\b/)).toBeInTheDocument()

    const pinned = region('Second GPU PCIe')
    expect(within(pinned).getByText('3.0')).toBeInTheDocument()
    expect(within(pinned).getByText('4.0')).toBeInTheDocument()
    expect(within(pinned).getByTestId('chart-series-RX')).toHaveAttribute('data-values', `${3 * MIB}`)
    expect(within(pinned).getByTestId('chart-series-TX')).toHaveAttribute('data-values', `${4 * MIB}`)
    expect(within(pinned).getByText(/^GPU 1\b/)).toBeInTheDocument()
  })
})

describe('the GPU power gauge', () => {
  // The socket renders its first snapshot at once and batches the rest onto a
  // two-second flush, so every snapshot after the first needs the clock moved.
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function openPowerPanel() {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'power', type: 'gpu-power', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })
    render(<App />)
    await act(() => configurationResponse(fetchMock))
    await act(async () => {})
  }

  function receiveLater(snapshot: MetricsSnapshot) {
    receive(snapshot)
    act(() => void vi.advanceTimersByTime(2000))
  }

  /** What the gauge says it draws: the value and the end of its scale. */
  const gauge = () => within(region('GPU power')).getByRole('img').getAttribute('aria-label')

  const gb10 = (power_watts: number) =>
    makeGpu(0, { name: 'NVIDIA GB10', power_watts, power_limit_watts: 120 })

  it('fills against the power limit, so the same draw reads the same after a spike', async () => {
    await openPowerPanel()

    receive(makeSnapshot(1000, [gb10(60)]))
    expect(gauge()).toBe('GPU power 60 W of 120')

    receiveLater(makeSnapshot(2000, [gb10(110)]))
    expect(gauge()).toBe('GPU power 110 W of 120')

    receiveLater(makeSnapshot(3000, [gb10(60)]))
    expect(gauge()).toBe('GPU power 60 W of 120')
  })

  // A GPU with no power limit, as the collector sends it: the highest draw it
  // has seen from this GPU since the server started rides along as the peak.
  const unrated = (power_watts: number, power_peak_watts: number | null) =>
    makeGpu(0, { power_watts, power_limit_watts: null, power_peak_watts })

  it('fills against the server-side peak when the GPU reports no power limit', async () => {
    // The scale used to be the peak of this page's own chart window, so the
    // same 9 W read nearly full on a fresh page and nearly empty while a spike
    // was still in the window. A fresh page now opens on the server's peak.
    await openPowerPanel()

    receive(makeSnapshot(1000, [unrated(40, 80)]))
    expect(gauge()).toBe('GPU power 40 W of 80')

    receiveLater(makeSnapshot(2000, [unrated(80, 80)]))
    expect(gauge()).toBe('GPU power 80 W of 80')

    receiveLater(makeSnapshot(3000, [unrated(40, 80)]))
    expect(gauge()).toBe('GPU power 40 W of 80')
    expect(within(region('GPU power')).getByText(/80 W peak/)).toBeInTheDocument()
  })

  const warned = () => within(region('GPU power')).queryByText(/\babove \d+ W/i) !== null

  it('warns near the power limit, and never near the highest draw it has seen', async () => {
    // A share of a peak that moves with the draw says nothing about what is
    // safe, so a GPU without a limit has no limits to be outside of.
    await openPowerPanel()
    act(() => MockWebSocket.instances[0].connect())

    for (const ts of [1000, 2000, 3000]) receiveLater(makeSnapshot(ts, [gb10(115)]))
    expect(warned()).toBe(true)

    receiveLater(makeSnapshot(4000, [unrated(80, 80)]))
    expect(warned()).toBe(false)
  })

  it('keeps the value and drops the warning when the connection is lost', async () => {
    await openPowerPanel()
    act(() => MockWebSocket.instances[0].connect())
    for (const ts of [1000, 2000, 3000]) receiveLater(makeSnapshot(ts, [gb10(115)]))
    expect(warned()).toBe(true)

    act(() => MockWebSocket.instances[0].close())

    expect(reads('GPU power')).toBe('115')
    expect(warned()).toBe(false)
  })

  it('shows the draw without a gauge before the GPU has a peak to scale by', async () => {
    await openPowerPanel()

    receive(makeSnapshot(1000, [unrated(9.16, null)]))
    receiveLater(makeSnapshot(2000, [unrated(60, null)]))
    receiveLater(makeSnapshot(3000, [unrated(9.16, null)]))

    const panel = region('GPU power')
    expect(within(panel).queryByRole('img', { name: /W of/ })).not.toBeInTheDocument()
    expect(reads('GPU power')).toBe('9')
  })
})
