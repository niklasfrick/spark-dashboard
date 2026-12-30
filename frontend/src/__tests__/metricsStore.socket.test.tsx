import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { useEffect } from 'react'
import { MetricsStoreProvider } from '../hooks/MetricsStoreProvider'
import { useGpuEvents, useMetricSeriesSet, useMetricsStore } from '../hooks/useMetricsStore'
import { useMetrics } from '../hooks/useMetrics'
import { MetricsHistoryStore } from '../lib/metricsHistoryStore'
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
      swap_total_bytes: 0,
      swap_used_bytes: 0,
      pressure_some_avg10_percent: 0,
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

/** The backend's history frame: the snapshots as one gzipped JSON array. */
function historyFrame(snapshots: MetricsSnapshot[]): Promise<ArrayBuffer> {
  const json = new Response(JSON.stringify(snapshots)).body!
  return new Response(json.pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
}

/** The app's real wiring: the socket hook feeding the store, as App does. */
function Feed() {
  useMetrics(useMetricsStore())
  return null
}

const renderCounts: Record<string, number> = {}

/** A component subscribed to a single series, the way a panel will be. The
 *  dependency-less effect runs once per committed render, which is the count
 *  the spec asserts on — a skipped re-render leaves it untouched. */
function Probe({ series }: { series: string }) {
  const [data] = useMetricSeriesSet([series], '5m')
  useEffect(() => {
    renderCounts[series] = (renderCounts[series] ?? 0) + 1
  })
  return <output data-testid={series}>{data.map((p) => p.value).join(',')}</output>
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

  it('re-renders only the subscribers of the series a snapshot changed', () => {
    render(
      <MetricsStoreProvider>
        <Feed />
        <Probe series="gpuUtil" />
        <Probe series="gpuTemp" />
      </MetricsStoreProvider>,
    )
    const socket = MockWebSocket.instances[0]

    // The very first frame flushes into the UI immediately.
    act(() => socket.receive(JSON.stringify(snapshot(1000, 11, 40))))
    expect(screen.getByTestId('gpuUtil')).toHaveTextContent('11')
    expect(screen.getByTestId('gpuTemp')).toHaveTextContent('40')

    const utilRenders = renderCounts['gpuUtil']
    const tempRenders = renderCounts['gpuTemp']

    // The next frame carries no temperature, and goes in on receipt too.
    act(() => socket.receive(JSON.stringify(snapshot(2000, 12, null))))

    expect(screen.getByTestId('gpuUtil')).toHaveTextContent('11,12')
    expect(renderCounts['gpuUtil']).toBeGreaterThan(utilRenders)
    // The temperature series gained nothing, so its subscriber did not render.
    expect(renderCounts['gpuTemp']).toBe(tempRenders)
    expect(screen.getByTestId('gpuTemp')).toHaveTextContent('40')
  })

  /** The GPU events the store lists for a 15 m window, by detail. */
  function Events() {
    const events = useGpuEvents('15m')
    return <output data-testid="events">{events.map((e) => e.detail).join(',')}</output>
  }

  const withEvent = (ts: number, util: number, detail: string): MetricsSnapshot => ({
    ...snapshot(ts, util, 40),
    gpu_events: [{ timestamp_ms: ts, gpu_index: 0, event_type: 'thermal', detail }],
  })

  /** Hide the tab, run `whileHidden`, then show it again. */
  function hiddenFor(whileHidden: () => void): void {
    setHidden(true)
    try {
      act(whileHidden)
    } finally {
      setHidden(false)
    }
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }

  it('refills the span a hidden tab skipped from the history once it is visible', async () => {
    const backfill = vi.spyOn(MetricsHistoryStore.prototype, 'backfill')
    render(
      <MetricsStoreProvider>
        <Feed />
        <Probe series="gpuUtil" />
        <Events />
      </MetricsStoreProvider>,
    )
    const first = MockWebSocket.instances[0]
    act(() => {
      first.connect()
      first.receive(JSON.stringify(snapshot(1000, 11, 40)))
    })

    // A tab hidden for less than a sample skipped nothing and keeps its socket.
    hiddenFor(() => {})
    expect(MockWebSocket.instances).toHaveLength(1)

    hiddenFor(() => {
      first.receive(JSON.stringify(withEvent(2000, 12, 'while-hidden')))
      first.receive(JSON.stringify(snapshot(3000, 13, 40)))
    })
    // Visible again, it draws nothing across the gap yet and asks for what
    // came after the newest sample it holds.
    expect(screen.getByTestId('gpuUtil')).toHaveTextContent(/^11$/)
    expect(MockWebSocket.instances).toHaveLength(2)
    const second = MockWebSocket.instances[1]
    expect(second.url).toMatch(/\/ws\?since=1000$/)
    expect(first.readyState).toBe(3)

    const skipped = await historyFrame([withEvent(2000, 12, 'while-hidden'), snapshot(3000, 13, 40)])
    await act(async () => {
      second.connect()
      second.receive(skipped)
      second.receive(JSON.stringify(snapshot(3000, 13, 40)))
      second.receive(JSON.stringify(snapshot(4000, 14, 40)))
      await vi.waitFor(() => expect(backfill).toHaveBeenCalledTimes(1))
    })
    // Every skipped sample is appended once, after the ones already drawn.
    expect(screen.getByTestId('gpuUtil')).toHaveTextContent(/^11,12,13,14$/)
    expect(screen.getByTestId('events')).toHaveTextContent(/^while-hidden$/)

    // The closed socket schedules no redial of its own (the backoff is 1 s).
    act(() => vi.advanceTimersByTime(5_000))
    expect(MockWebSocket.instances).toHaveLength(2)
    backfill.mockRestore()
  })

  it('keeps the events a hidden tab skipped when the backend sends no history', () => {
    render(
      <MetricsStoreProvider>
        <Feed />
        <Probe series="gpuUtil" />
        <Events />
      </MetricsStoreProvider>,
    )
    const first = MockWebSocket.instances[0]
    act(() => {
      first.connect()
      first.receive(JSON.stringify(snapshot(1000, 11, 40)))
    })
    hiddenFor(() => {
      first.receive(JSON.stringify(withEvent(2000, 12, 'one-tick')))
      first.receive(JSON.stringify(snapshot(3000, 13, 40)))
    })

    // An older backend answers the redial with live snapshots only: the line
    // spans the gap in one segment, and the skipped event still lands.
    const second = MockWebSocket.instances[1]
    act(() => {
      second.connect()
      second.receive(JSON.stringify(snapshot(4000, 14, 40)))
    })
    expect(screen.getByTestId('gpuUtil')).toHaveTextContent(/^11,14$/)
    expect(screen.getByTestId('events')).toHaveTextContent(/^one-tick$/)
  })

  it('opens on the backend history, and a reconnect fills its gap once', async () => {
    const backfill = vi.spyOn(MetricsHistoryStore.prototype, 'backfill')
    render(
      <MetricsStoreProvider>
        <Feed />
        <Probe series="gpuUtil" />
      </MetricsStoreProvider>,
    )
    const opening = await historyFrame([snapshot(1000, 11, 40), snapshot(2000, 12, 40)])
    const gapFill = await historyFrame([snapshot(3000, 13, 40), snapshot(4000, 14, 40)])
    const first = MockWebSocket.instances[0]
    // A fresh page holds nothing, so it asks for all the history there is.
    expect(first.url).toMatch(/\/ws\?since=0$/)

    await act(async () => {
      first.connect()
      first.receive(opening)
      await vi.waitFor(() => expect(backfill).toHaveBeenCalledTimes(1))
    })
    // The charts open on the history, before any live snapshot.
    expect(screen.getByTestId('gpuUtil')).toHaveTextContent('11,12')

    // The live stream can repeat the newest kept snapshot: it is taken once.
    act(() => first.receive(JSON.stringify(snapshot(2000, 12, 40))))
    act(() => first.receive(JSON.stringify(snapshot(3000, 13, 40))))
    expect(screen.getByTestId('gpuUtil')).toHaveTextContent('11,12,13')

    // The socket drops; the redial asks only for what came after.
    act(() => first.close())
    act(() => vi.advanceTimersByTime(1000))
    const second = MockWebSocket.instances[1]
    expect(second.url).toMatch(/\/ws\?since=3000$/)
    await act(async () => {
      second.connect()
      // A history that overlaps what the page holds adds only the rest, and a
      // live snapshot that lands while it is unpacked follows it.
      second.receive(gapFill)
      second.receive(JSON.stringify(snapshot(5000, 15, 40)))
      await vi.waitFor(() => expect(backfill).toHaveBeenCalledTimes(2))
    })
    expect(screen.getByTestId('gpuUtil')).toHaveTextContent('11,12,13,14,15')
    backfill.mockRestore()
  })
})
