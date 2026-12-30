import { act, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import App from '@/App'
import { GridPanel } from '@/components/grid/GridPanel'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { DEFAULT_TIME_WINDOW, type DashboardPanel } from '@/lib/dashboard/schema'
import { serveConfiguration } from '@/test/configurationServer'
import { MockWebSocket, substituteWebSocket } from '@/test/websocket'
import type { MetricsSnapshot } from '@/types/metrics'
import '@/index.css'

// A hardware panel laid out in its own box (#80): the form, the header and the
// plot all follow a measured size, which only a real layout engine produces.
// The thresholds are unit-tested in mode.test.ts; this spec holds the whole
// panel to its box, at the sizes the grid gives it.

const GIB = 1024 ** 3

const snapshot = (ts: number): MetricsSnapshot => ({
  timestamp_ms: ts,
  gpu: {
    index: 0,
    name: 'NVIDIA GB10',
    utilization_percent: 76,
    temperature_celsius: 88,
    power_watts: 220,
    power_limit_watts: 300,
    clock_graphics_mhz: 2100,
    clock_sm_mhz: 2100,
    clock_memory_mhz: 9000,
    fan_speed_percent: 30,
    memory_total_bytes: 48 * GIB,
    memory_used_bytes: 24 * GIB,
    pcie_rx_bytes_per_sec: 4_194_304,
    pcie_tx_bytes_per_sec: 2_097_152,
  },
  cpu: {
    name: 'Grace CPU',
    aggregate_percent: 25,
    per_core: Array.from({ length: 20 }, (_, id) => ({ id, usage_percent: id * 5 })),
  },
  memory: {
    total_bytes: 128 * GIB,
    used_bytes: 109 * GIB,
    available_bytes: 19 * GIB,
    cached_bytes: 12.8 * GIB,
    swap_total_bytes: 0,
    swap_used_bytes: 0,
    pressure_some_avg10_percent: 0,
    gpu_estimated_bytes: 60.7 * GIB,
    gpu_memory_total_bytes: null,
    gpu_memory_used_bytes: null,
    is_unified: true,
  },
  disk: { name: 'nvme0n1', read_bytes_per_sec: 4_194_304, write_bytes_per_sec: 2_097_152 },
  network: { name: 'eth0', rx_bytes_per_sec: 3_000_000, tx_bytes_per_sec: 400_000 },
  engines: [],
  gpu_events: [],
})

const TYPES: Partial<Record<DashboardPanel['type'], string>> = {
  'gpu-utilization': '76',
  'gpu-temperature': '88',
  'gpu-power': '220',
  'gpu-clock': '2,100',
  'gpu-memory': '50',
  'gpu-fan': '30',
  'gpu-pcie': '4.0',
  'cpu-utilization': '25',
  'cpu-cores': '95',
  memory: '109.0',
  'disk-io': '4.0',
  'network-io': '2.9',
}

function Ingest() {
  const store = useMetricsStore()
  useEffect(() => {
    for (let ts = 1000; ts <= 60_000; ts += 1000) store.ingest(snapshot(ts))
  }, [store])
  return null
}

function show(type: DashboardPanel['type'], width: number, height: number) {
  const panel: DashboardPanel = {
    id: 'panel',
    type,
    geometry: { x: 0, y: 0, w: 1, h: 1 },
    binding: FOLLOW,
    window: DEFAULT_TIME_WINDOW,
  }
  return render(
    <MetricsStoreProvider>
      <Ingest />
      <div style={{ width, height }}>
        <GridPanel panel={panel} />
      </div>
    </MetricsStoreProvider>,
  )
}

// Panels of the Overview page at 1920, 1440 and 1280 px, a page-wide one, and
// the smallest cell a laptop's grid makes.
const SIZES = [
  [932, 350],
  [464, 232],
  [322, 200],
  [283, 200],
  [150, 110],
  [110, 80],
] as const

describe('a hardware panel in the product stylesheet', () => {
  it.each(Object.entries(TYPES))('keeps %s and its value inside every size', async (type, value) => {
    for (const [width, height] of SIZES) {
      const { container, unmount } = show(type as DashboardPanel['type'], width, height)
      const where = `at ${width} x ${height}`
      const figure = await waitFor(() => {
        const found = [...container.querySelectorAll('b')].find((b) => b.textContent === value)
        expect(found, `the value ${where}`).toBeTruthy()
        return found!
      })
      await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

      const box = container.querySelector('section')!.getBoundingClientRect()
      const parts = [figure, ...container.querySelectorAll('svg text, dt')]
      for (const part of parts) {
        const { left, right, top, bottom } = part.getBoundingClientRect()
        // A clock label that is off the plot waits far outside it.
        if (right < -5000) continue
        const what = `${part.textContent} ${where}`
        expect(left, `left of ${what}`).toBeGreaterThanOrEqual(box.left)
        expect(right, `right of ${what}`).toBeLessThanOrEqual(box.right)
        expect(top, `top of ${what}`).toBeGreaterThanOrEqual(box.top)
        expect(bottom, `bottom of ${what}`).toBeLessThanOrEqual(box.bottom)
      }
      unmount()
    }
  })
})

describe('the Memory panel of the default page on a laptop', () => {
  const desktop = { width: window.innerWidth, height: window.innerHeight }
  const realWebSocket = globalThis.WebSocket
  beforeAll(() => {
    substituteWebSocket()
    return () => {
      globalThis.WebSocket = realWebSocket
    }
  })
  afterEach(() => browserPage.viewport(desktop.width, desktop.height))

  it.each([
    ['0.04 %', 0.04],
    ['Unavailable', null],
  ])('shows swap and pressure whole: %s', async (pressure, pressure_some_avg10_percent) => {
    await browserPage.viewport(1280, 800)
    await document.fonts.ready
    serveConfiguration()
    render(<App />)
    await screen.findByRole('region', { name: 'Memory' })
    const { memory, ...rest } = snapshot(1000)
    act(() =>
      MockWebSocket.instances.at(-1)!.receive(
        JSON.stringify({
          ...rest,
          memory: {
            ...memory,
            swap_total_bytes: 16 * GIB,
            // The longest it can be.
            swap_used_bytes: 999.9 * 1024 ** 2,
            pressure_some_avg10_percent,
          },
        }),
      ),
    )

    await waitFor(() => {
      const panel = screen.getByRole('region', { name: 'Memory' })
      const box = panel.getBoundingClientRect()
      const line = panel.querySelector('dl[title]')!
      const { bottom } = line.getBoundingClientRect()
      expect(bottom).toBeLessThanOrEqual(box.bottom)
      expect((line as HTMLElement).innerText.split(/\s+/).join(' ')).toBe(
        `Swap 999.9 MB Pressure ${pressure}`,
      )
      for (const part of line.querySelectorAll('dt, dd')) {
        const at = part.getBoundingClientRect()
        expect(at.right, part.textContent!).toBeLessThanOrEqual(box.right)
        expect(at.bottom, part.textContent!).toBeLessThanOrEqual(bottom)
      }
    })
  })
})
