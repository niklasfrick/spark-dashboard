import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { render, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryPanel } from '@/components/grid/panels/MemoryPanel'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { DEFAULT_TIME_WINDOW, type DashboardPanel } from '@/lib/dashboard/schema'
import type { MetricsSnapshot } from '@/types/metrics'
import '@/index.css'

// The Memory panel's chart next to a gauge whose legend is wider than the gauge.
//
// The legend ("GPU: 60.7 GB  CPU: 39.0 GB  Cache: 12.8 GB  Free: 9.2 GB") used to
// stay on one line, which widened the gauge column and left the chart whatever
// was over: 115 px of a 464 px panel at 1920, 23 px at 1440. The cause is CSS
// (a wrapping flex row sized by its own max-content never wraps), so this spec
// loads the product's stylesheet — `@/index.css`, built by Tailwind in this
// project — and measures the chart's real width at the panel sizes the Overview
// grid produces.

const GIB = 1024 ** 3

function snapshot(): MetricsSnapshot {
  return {
    timestamp_ms: 1000,
    gpu: {
      index: 0,
      name: 'GPU 0',
      utilization_percent: 76,
      temperature_celsius: 61,
      power_watts: 220,
      power_limit_watts: 300,
      clock_graphics_mhz: 2100,
      clock_sm_mhz: 2100,
      clock_memory_mhz: 9000,
      fan_speed_percent: 30,
      pcie_rx_bytes_per_sec: 0,
      pcie_tx_bytes_per_sec: 0,
    },
    cpu: { name: 'CPU', aggregate_percent: 25, per_core: [] },
    memory: {
      total_bytes: 128 * GIB,
      used_bytes: 109 * GIB,
      available_bytes: 19 * GIB,
      cached_bytes: 12.8 * GIB,
      gpu_estimated_bytes: 60.7 * GIB,
      gpu_memory_total_bytes: null,
      gpu_memory_used_bytes: null,
      is_unified: true,
    },
    disk: { name: 'disk', read_bytes_per_sec: 1, write_bytes_per_sec: 2 },
    network: { name: 'net', rx_bytes_per_sec: 3, tx_bytes_per_sec: 4 },
    engines: [],
    gpu_events: [],
  }
}

const panel: DashboardPanel = {
  id: 'memory',
  type: 'memory',
  geometry: { x: 0, y: 0, w: 1, h: 1 },
  binding: FOLLOW,
  window: DEFAULT_TIME_WINDOW,
}

function Ingest() {
  const store = useMetricsStore()
  useEffect(() => {
    store.ingest(snapshot())
  }, [store])
  return null
}

// Content boxes of the Memory panel on the Overview page, measured on the live
// dashboard: the panel less its frame's padding and title row.
const CASES = [
  { viewport: [1920, 1080], width: 440, height: 204 },
  { viewport: [1440, 900], width: 322, height: 160 },
  { viewport: [1280, 800], width: 283, height: 160 },
] as const

let restoreViewport = { width: 0, height: 0 }

beforeAll(() => {
  restoreViewport = { width: window.innerWidth, height: window.innerHeight }
})

afterAll(async () => {
  await browserPage.viewport(restoreViewport.width, restoreViewport.height)
})

describe('the Memory panel in the product stylesheet', () => {
  for (const { viewport, width, height } of CASES) {
    it(`keeps the chart wide next to the gauge at ${viewport[0]} px`, async () => {
      await browserPage.viewport(viewport[0], viewport[1])
      const { container } = render(
        <MetricsStoreProvider>
          <Ingest />
          <div data-testid="box" style={{ width, height }}>
            <MemoryPanel panel={panel} />
          </div>
        </MetricsStoreProvider>,
      )

      const chart = await waitFor(() => {
        const el = container.querySelector('[data-chart]')
        expect(el).toBeTruthy()
        return el as HTMLElement
      })
      const box = container.querySelector('[data-testid="box"]') as HTMLElement

      // The chart keeps a real share of the panel: under 45% it is a sliver
      // beside a 96 px gauge (it was 25%, 6% and 0% at these three sizes).
      expect(chart.getBoundingClientRect().width).toBeGreaterThanOrEqual(box.clientWidth * 0.45)

      // Wrapping the legend must not push its last line out of the box, where
      // the panel's overflow clipping would cut it off.
      const free = Array.from(container.querySelectorAll('span')).find((el) =>
        el.textContent?.startsWith('Free'),
      )
      expect(free).toBeTruthy()
      expect(free!.getBoundingClientRect().bottom).toBeLessThanOrEqual(box.getBoundingClientRect().bottom)
    })
  }
})
