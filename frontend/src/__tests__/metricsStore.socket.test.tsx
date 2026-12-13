import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { useEffect } from 'react'
import { MetricsStoreProvider } from '../hooks/MetricsStoreProvider'
import { useGpuEvents, useMetricSeries } from '../hooks/useMetricsStore'
import { useMetrics } from '../hooks/useMetrics'
import { useMetricsIngest } from '../hooks/useMetricsIngest'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import type { MetricsSnapshot } from '../types/metrics'

// The store is deliberately tested through the substituted WebSocket — the
// same seam the log panel spec uses — so the real ingest and subscription
// logic runs end to end instead of being mocked away.
substituteWebSocket()

function snapshot(ts: number, util: number, temp: number | null): MetricsSnapshot {
  return {
    timestamp_ms: ts,
    gpu: {
      index: 0,
      name: 'GPU 0',
      utilization_percent: util,
      temperature_celsius: temp,
      power_watts: null,
      power_limit_watts: null,
      clock_graphics_mhz: null,
      clock_sm_mhz: null,
      clock_memory_mhz: null,
      fan_speed_percent: null,
      pcie_rx_bytes_per_sec: null,
      pcie_tx_bytes_per_sec: null,
    },
    cpu: { name: 'CPU', aggregate_percent: 25, per_core: [] },
    memory: {
      total_bytes: 128,
      used_bytes: 64,
      available_bytes: 64,
      cached_bytes: 8,
      gpu_estimated_bytes: null,
      gpu_memory_total_bytes: null,
      gpu_memory_used_bytes: null,
      is_unified: false,
    },
    disk: { name: 'disk', read_bytes_per_sec: 1, write_bytes_per_sec: 2 },
    network: { name: 'net', rx_bytes_per_sec: 3, tx_bytes_per_sec: 4 },
    engines: [],
    gpu_events: [],
  }
}

/** The app's real wiring: the socket hook feeding the store, as App does. */
function Feed() {
  const { metrics } = useMetrics()
  useMetricsIngest(metrics)
  return null
}

const renderCounts: Record<string, number> = {}

/** A component subscribed to a single series, the way a panel will be. The
 *  dependency-less effect runs once per committed render, which is the count
 *  the spec asserts on — a skipped re-render leaves it untouched. The store
 *  serves 60 rows from the first snapshot on, so the spec reads the row count
 *  and the live edge, not every value. */
function Probe({ series }: { series: string }) {
  const data = useMetricSeries(series)
  useEffect(() => {
    renderCounts[series] = (renderCounts[series] ?? 0) + 1
  })
  return (
    <output data-testid={series}>{`${data.length}:${data.at(-1)?.value ?? ''}`}</output>
  )
}

/** jsdom's `document.hidden` is a plain prototype getter; shadow it on the
 *  instance so a spec can drive the hidden-tab path. Always restored. */
function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
}

describe('metrics store through the substituted socket', () => {
  beforeEach(() => {
    MockWebSocket.instances = []
    for (const key of Object.keys(renderCounts)) delete renderCounts[key]
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('re-renders the subscribers of every series with state', () => {
    render(
      <MetricsStoreProvider>
        <Feed />
        <Probe series="gpuUtil" />
        <Probe series="gpuTemp" />
      </MetricsStoreProvider>,
    )
    const socket = MockWebSocket.instances[0]

    // The very first frame ingests immediately — receipt is the flush.
    act(() => socket.receive(JSON.stringify(snapshot(1000, 11, 40))))
    expect(screen.getByTestId('gpuUtil')).toHaveTextContent('60:11')
    expect(screen.getByTestId('gpuTemp')).toHaveTextContent('60:40')

    const utilRenders = renderCounts['gpuUtil']
    const tempRenders = renderCounts['gpuTemp']

    // The next frame goes in on receipt too — no timer advance. ts 6000
    // crosses the 5 s bucket boundary, so gpuUtil re-seeds with 12 instead
    // of EMA-ing toward it.
    act(() => socket.receive(JSON.stringify(snapshot(6000, 12, null))))

    expect(screen.getByTestId('gpuUtil')).toHaveTextContent('60:12')
    expect(renderCounts['gpuUtil']).toBeGreaterThan(utilRenders)
    // Temperature carried no value this snapshot, but it has state: its
    // subscriber re-renders too, the live edge riding the newest timestamp
    // with the carried value.
    expect(renderCounts['gpuTemp']).toBeGreaterThan(tempRenders)
    expect(screen.getByTestId('gpuTemp')).toHaveTextContent('60:40')
  })

  it('keeps the events of a snapshot replaced before it was ingested', () => {
    function Events() {
      const events = useGpuEvents('15m')
      return <output data-testid="events">{events.map((e) => e.detail).join(',')}</output>
    }
    render(
      <MetricsStoreProvider>
        <Feed />
        <Events />
      </MetricsStoreProvider>,
    )
    const socket = MockWebSocket.instances[0]
    const withEvent = (ts: number, detail: string) => ({
      ...snapshot(ts, 10, 40),
      gpu_events: [{ timestamp_ms: ts, gpu_index: 0, event_type: 'thermal', detail }],
    })

    // The coalescing window is the hidden tab now, not a timer: two frames
    // arrive while hidden, the second replaces the first in pendingRef, and
    // the first one's event must survive the replacement.
    setHidden(true)
    try {
      act(() => {
        socket.receive(JSON.stringify(withEvent(2000, 'one-tick')))
        socket.receive(JSON.stringify(snapshot(3000, 10, 40)))
      })
      // Nothing is flushed while hidden.
      expect(screen.getByTestId('events')).toHaveTextContent('')

      setHidden(false)
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })

      expect(screen.getByTestId('events')).toHaveTextContent('one-tick')
    } finally {
      setHidden(false)
    }
  })
})
