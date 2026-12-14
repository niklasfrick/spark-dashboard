import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { TimeSeriesChart } from '../components/charts/TimeSeriesChart'
import { LiveMotionContext } from '../hooks/useLiveMotion'
import { MetricsStoreContext, useMetricSeries } from '../hooks/useMetricsStore'
import { MetricsHistoryStore } from '../lib/metricsHistoryStore'
import type { MetricsSnapshot } from '../types/metrics'
import {
  ChartContainer,
  ChartTooltipContent,
} from '../components/ui/chart'

const sampleData = [
  { timestamp: 1700000000000, value: 50 },
  { timestamp: 1700000001000, value: 55 },
  { timestamp: 1700000002000, value: 60 },
  { timestamp: 1700000003000, value: 58 },
]

describe('TimeSeriesChart', () => {
  it('renders chart container', () => {
    const { container } = render(<TimeSeriesChart window="5m" data={sampleData} />)
    const chart = container.querySelector('[data-slot="chart"]')
    expect(chart).not.toBeNull()
  })

  it('renders both line labels for the Cache (KV + Prefix Hit) multi-series chart', () => {
    const prefixData = [
      { timestamp: 1700000000000, value: 10 },
      { timestamp: 1700000001000, value: 20 },
    ]
    const { container } = render(
      <TimeSeriesChart
        window="5m"
        title="Cache"
        series={[
          { data: sampleData, label: 'KV Cache', color: '#76B900' },
          { data: prefixData, label: 'Prefix Hit', color: '#3b82f6' },
        ]}
        yDomain={[0, 100]}
        unit="%"
      />,
    )
    const chart = container.querySelector('[data-slot="chart"]')
    expect(chart).not.toBeNull()
    expect(screen.queryByText('KV Cache')).not.toBeNull()
    expect(screen.queryByText('Prefix Hit')).not.toBeNull()
  })

  it('renders all four labels for the Latency (TTFT + Queue + ITL + TPOT) chart', () => {
    const other = [
      { timestamp: 1700000000000, value: 12 },
      { timestamp: 1700000001000, value: 14 },
    ]
    const { container } = render(
      <TimeSeriesChart
        window="5m"
        title="Latency · Avg"
        series={[
          { data: sampleData, label: 'TTFT', color: '#f59e0b', axis: 'left' },
          { data: other, label: 'Queue', color: '#8b5cf6', axis: 'right' },
          { data: other, label: 'ITL', color: '#14b8a6', axis: 'right' },
          { data: other, label: 'TPOT', color: '#ec4899', axis: 'right' },
        ]}
        unit="ms"
      />,
    )
    const chart = container.querySelector('[data-slot="chart"]')
    expect(chart).not.toBeNull()
    expect(screen.queryByText('TTFT')).not.toBeNull()
    expect(screen.queryByText('Queue')).not.toBeNull()
    expect(screen.queryByText('ITL')).not.toBeNull()
    expect(screen.queryByText('TPOT')).not.toBeNull()
  })

  it('renders short throughput legend labels without the tok/s unit', () => {
    render(
      <TimeSeriesChart
        window="5m"
        title="Prefill Throughput (tok/s)"
        hideTooltipLabel
        series={[
          { data: sampleData, label: 'Live', color: '#76B900' },
          { data: sampleData, label: 'Avg', color: '#3b82f6' },
          { data: sampleData, label: 'Per-req', color: '#a855f7' },
        ]}
        unit="tok/s"
      />,
    )
    expect(screen.queryByText('Prefill Throughput (tok/s)')).not.toBeNull()
    expect(screen.queryByText('Live')).not.toBeNull()
    expect(screen.queryByText('Avg')).not.toBeNull()
    expect(screen.queryByText('Per-req')).not.toBeNull()
    // The unit lives in the title now, never in a legend label.
    expect(screen.queryByText('Live tok/s')).toBeNull()
    expect(screen.queryByText('Avg tok/s')).toBeNull()
    expect(screen.queryByText('Per-req tok/s')).toBeNull()
  })

  it('uses tooltipLabel as the tooltip header when provided', () => {
    const config = { s0: { label: 'Live', color: '#76B900' } }
    const payload = [
      { dataKey: 's0', name: 's0', value: 60, color: '#76B900' },
    ] as unknown as ComponentProps<typeof ChartTooltipContent>['payload']
    render(
      <ChartContainer config={config}>
        <ChartTooltipContent
          active
          payload={payload}
          labelFormatter={() => 'Tokens / sec'}
        />
      </ChartContainer>,
    )
    expect(screen.queryByText('Tokens / sec')).not.toBeNull()
  })

  it('falls back to the first series label as tooltip header without tooltipLabel', () => {
    const config = { s0: { label: 'Live', color: '#76B900' } }
    const payload = [
      { dataKey: 's0', name: 's0', value: 60, color: '#76B900' },
    ] as unknown as ComponentProps<typeof ChartTooltipContent>['payload']
    render(
      <ChartContainer config={config}>
        <ChartTooltipContent active payload={payload} />
      </ChartContainer>,
    )
    expect(screen.queryByText('Tokens / sec')).toBeNull()
    expect(screen.queryAllByText('Live').length).toBeGreaterThan(0)
  })

  it('hides the tooltip header when hideLabel is set', () => {
    const config = { s0: { label: 'TTFT', color: '#f59e0b' } }
    const payload = [
      { dataKey: 's0', name: 's0', value: 42, color: '#f59e0b' },
    ] as unknown as ComponentProps<typeof ChartTooltipContent>['payload']
    render(
      <ChartContainer config={config}>
        <ChartTooltipContent active payload={payload} hideLabel />
      </ChartContainer>,
    )
    // Header row gone; the series label still renders in the value row.
    expect(screen.queryAllByText('TTFT').length).toBe(1)
  })

  it('shows the seriesLabel (not the unit) as the single-line tooltip row name', () => {
    // Mirrors the config TimeSeriesChart builds in single-line mode when
    // seriesLabel is provided: { value: { label: seriesLabel } }.
    const config = { value: { label: 'E2E Latency', color: '#76B900' } }
    const payload = [
      { dataKey: 'value', name: 'value', value: 1.2, color: '#76B900' },
    ] as unknown as ComponentProps<typeof ChartTooltipContent>['payload']
    render(
      <ChartContainer config={config}>
        <ChartTooltipContent active payload={payload} hideLabel />
      </ChartContainer>,
    )
    expect(screen.queryByText('E2E Latency')).not.toBeNull()
    expect(screen.queryByText('s')).toBeNull()
  })
})

/** The plot area, from the clip rect the time labels are drawn through. */
function plotBox(container: HTMLElement) {
  const rect = container.querySelector('.recharts-cartesian-axis-ticks clipPath rect')
  const n = (name: string) => Number(rect?.getAttribute(name))
  return { x: n('x'), y: n('y'), width: n('width'), height: n('height') - 40 }
}

/**
 * Where each vertex of the chart's first line is on screen right now. The line
 * is drawn on time, and its group's transform maps time onto the plot.
 */
function onScreen(container: HTMLElement): Array<{ x: number; y: number }> {
  const transform = container.querySelector('.live-lines')?.getAttribute('transform') ?? ''
  const [a, , , , e] = (/matrix\(([^)]*)\)/.exec(transform)?.[1] ?? '1,0,0,1,0,0').split(',').map(Number)
  const d = container.querySelector('.live-line')?.getAttribute('d') ?? ''
  return [...d.matchAll(/[ML]([-\d.e]+),([-\d.e]+)/g)].map((m) => ({
    x: a * Number(m[1]) + e,
    y: Number(m[2]),
  }))
}

/** What the chart shows at this instant: each vertex of the line where it is
 *  on screen, and the value it reads on the 0–100 axis. */
function frame(container: HTMLElement): Array<{ x: number; value: number }> {
  const plot = plotBox(container)
  return onScreen(container).map(({ x, y }) => ({
    x,
    value: ((plot.y + plot.height - y) / plot.height) * 100,
  }))
}

/** A snapshot at `ts` with every hardware reading present and no engines. */
function snapshotAt(ts: number, gpuUtil = 50): MetricsSnapshot {
  return {
    timestamp_ms: ts,
    gpu: {
      index: 0,
      name: 'GPU 0',
      utilization_percent: gpuUtil,
      memory_total_bytes: null,
      memory_used_bytes: null,
      temperature_celsius: 40,
      power_watts: 100,
      power_limit_watts: 300,
      clock_graphics_mhz: 1800,
      clock_sm_mhz: null,
      clock_memory_mhz: null,
      fan_speed_percent: null,
      pcie_rx_bytes_per_sec: null,
      pcie_tx_bytes_per_sec: null,
    },
    cpu: { name: 'CPU', aggregate_percent: 25, per_core: [] },
    memory: {
      total_bytes: 128,
      display_total_bytes: 128,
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

/** The operator asked the system for reduced motion. */
function reduceMotion(): void {
  vi.stubGlobal(
    'matchMedia',
    () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList,
  )
}

describe('TimeSeriesChart time axis', () => {
  const T = 1_700_000_300_000
  const FIVE_MINUTES = 300_000

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fills the plot with the history it has, ending at the newest sample', () => {
    const data = [
      { timestamp: T - 60_000, value: 10 },
      { timestamp: T - 30_000, value: 30 },
      { timestamp: T, value: 20 },
    ]
    const { container } = render(<TimeSeriesChart window="5m" data={data} yDomain={[0, 100]} />)
    const plot = plotBox(container)
    const [first, middle, last] = onScreen(container)

    expect(first.x).toBeCloseTo(plot.x)
    expect(middle.x).toBeCloseTo(plot.x + plot.width / 2)
    expect(last.x).toBeCloseTo(plot.x + plot.width)
  })

  it('spans at least ten seconds, so a first sample or two do not fill it alone', () => {
    const data = [
      { timestamp: T - 1000, value: 10 },
      { timestamp: T, value: 20 },
    ]
    const { container } = render(<TimeSeriesChart window="5m" data={data} yDomain={[0, 100]} />)
    const plot = plotBox(container)
    const [first, last] = onScreen(container)

    expect(first.x).toBeCloseTo(plot.x + plot.width * 0.9)
    expect(last.x).toBeCloseTo(plot.x + plot.width)
  })

  it('ends at the newest sample on the page, not the series own', () => {
    // Stepping, so the axis ends exactly at that sample.
    reduceMotion()
    // The series stopped a minute ago; the page has kept receiving snapshots.
    const store = new MetricsHistoryStore()
    act(() => store.ingest(snapshotAt(T)))
    const data = [
      { timestamp: T - 120_000, value: 10 },
      { timestamp: T - 60_000, value: 20 },
    ]
    const { container } = render(
      <MetricsStoreContext.Provider value={store}>
        <TimeSeriesChart window="5m" data={data} yDomain={[0, 100]} />
      </MetricsStoreContext.Provider>,
    )
    const plot = plotBox(container)
    const [first, last] = onScreen(container)

    expect(first.x).toBeCloseTo(plot.x)
    expect(last.x).toBeCloseTo(plot.x + plot.width / 2)
  })

  it('spans the window at most, leaving older points off the left edge', () => {
    const data = [
      { timestamp: T - 400_000, value: 10 },
      { timestamp: T, value: 20 },
    ]
    const { container } = render(<TimeSeriesChart window="5m" data={data} yDomain={[0, 100]} />)
    const plot = plotBox(container)
    const [stale, newest] = onScreen(container)

    // The stale point sits at its own time, left of the plot, where the clip
    // hides it, instead of widening the axis to reach it.
    expect(stale.x).toBeCloseTo(plot.x - plot.width * (100_000 / FIVE_MINUTES))
    expect(newest.x).toBeCloseTo(plot.x + plot.width)
  })
})

/** A distinct-looking value per sample, so a vertex can be told from its neighbours. */
const valueOf = (i: number) => (i * 37) % 101

describe('TimeSeriesChart scrolling', () => {
  const T0 = 1_700_000_000_000
  const FRAME_MS = 16
  const FIVE_MINUTES = 300_000
  /** How late sample `n` lands: 0–90 ms, a different amount each time. */
  const lateness = (n: number) => (n * 53) % 91

  function GpuChart() {
    const data = useMetricSeries('gpuUtil', '5m')
    return <TimeSeriesChart window="5m" data={data} yDomain={[0, 100]} />
  }

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'],
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  /**
   * A store holding `history` samples, one a second, each landing as late as
   * `lateness` says, the newest landing now; and a feed that goes on the same
   * way.
   */
  function liveStore(history: number) {
    const store = new MetricsHistoryStore()
    const base = performance.now() - (history - 1) * 1000 - lateness(history - 1)
    const landsAt = (i: number) => base + i * 1000 + lateness(i)
    for (let i = 0; i < history; i++) store.ingest(snapshotAt(T0 + i * 1000, valueOf(i)), landsAt(i))
    let next = history
    return {
      store,
      /** Delivers every sample that has landed by now. */
      deliver() {
        while (performance.now() >= landsAt(next)) {
          store.ingest(snapshotAt(T0 + next * 1000, valueOf(next)))
          next++
        }
      },
      /** Delivers the next sample now, whenever it was due. */
      push() {
        store.ingest(snapshotAt(T0 + next * 1000, valueOf(next)))
        next++
      },
    }
  }

  function renderChart(store: MetricsHistoryStore) {
    const { container } = render(
      <MetricsStoreContext.Provider value={store}>
        <GpuChart />
      </MetricsStoreContext.Provider>,
    )
    return container
  }

  /** Plays `ms` of animation frames with samples landing as they fall due,
   *  and hands each frame to `check`. */
  function play(ms: number, deliver: () => void, check: () => void) {
    for (let t = 0; t < ms; t += FRAME_MS) {
      act(() => {
        vi.advanceTimersByTime(FRAME_MS)
        deliver()
      })
      check()
    }
  }

  it('moves every drawn vertex left with time and never changes one', () => {
    const live = liveStore(330)
    const container = renderChart(live.store)
    const plot = plotBox(container)
    const right = plot.x + plot.width
    const pxPerMs = plot.width / FIVE_MINUTES

    let previous = frame(container)
    let aged = 0
    let appended = 0
    play(15_200, live.deliver, () => {
      const current = frame(container)
      // Line up the two frames: the oldest vertex may have aged out.
      const dropped = previous.length > 0 && current[0]?.value !== previous[0].value ? 1 : 0
      const kept = previous.slice(dropped)
      // Only a vertex already scrolled out of view ages out.
      if (dropped) {
        expect(previous[0].x).toBeLessThan(plot.x)
        aged++
      }
      // Every vertex drawn before is still drawn, with its value, and all of
      // them moved left by the same amount: the time that passed, give or take
      // the tenth the clock may ease by.
      const moves = kept.map((v, i) => {
        expect(current[i].value).toBe(v.value)
        return v.x - current[i].x
      })
      expect(Math.max(...moves) - Math.min(...moves)).toBeLessThan(1e-6)
      expect(moves[0]).toBeGreaterThan(FRAME_MS * pxPerMs * 0.89)
      expect(moves[0]).toBeLessThan(FRAME_MS * pxPerMs * 1.11)
      if (current.length > kept.length) {
        // A new sample appears past the right edge and scrolls in from there,
        // its segment starting on screen soon after it lands: within the
        // latest of these deliveries (90 ms) and two frames.
        expect(current.at(-1)!.x).toBeGreaterThan(right)
        expect(current.at(-2)!.x - right).toBeLessThan(130 * pxPerMs)
        appended++
      }
      // The line always reaches the right edge.
      expect(current.at(-1)!.x).toBeGreaterThanOrEqual(right)
      expect(current.some((v) => v.x <= right)).toBe(true)
      previous = current
    })

    expect(appended).toBe(15)
    expect(aged).toBe(15)
    // Each vertex sits at its sample's time: a second apart, one second of
    // axis apart, and reading the value that sample carried.
    const last = frame(container)
    for (let i = 1; i < last.length; i++) {
      expect(last[i].x - last[i - 1].x).toBeCloseTo(1000 * pxPerMs, 6)
    }
    expect(last.at(-1)!.value).toBeCloseTo(valueOf(330 + 14), 1)
  })

  it('widens the axis as history builds up, keeping every vertex at its time and value', () => {
    // Twenty seconds of history, well short of the 5 m window.
    const live = liveStore(20)
    const container = renderChart(live.store)
    const plot = plotBox(container)
    const right = plot.x + plot.width

    let previous = frame(container)
    let pxPerSample = Infinity
    /** The seconds of history the plot spans now. */
    const span = () => plot.width / pxPerSample
    play(12_500, live.deliver, () => {
      const current = frame(container)
      // Nothing has aged out: vertex i is sample i, and still reads its value.
      previous.forEach((v, i) => expect(current[i].value).toBe(v.value))
      // Every vertex sits at its own time on one shared scale: a second apart,
      // the same distance apart. That distance only shrinks as the axis widens.
      const step = (current.at(-1)!.x - current[0].x) / (current.length - 1)
      current.forEach((v, i) => expect(v.x).toBeCloseTo(current[0].x + i * step, 6))
      expect(step).toBeLessThanOrEqual(pxPerSample + 1e-9)
      if (pxPerSample === Infinity) expect(plot.width / step).toBeLessThan(19)
      pxPerSample = step
      // The line fills the plot: from the oldest sample at the left edge to
      // past the right one.
      expect(current[0].x).toBeCloseTo(plot.x, 6)
      expect(current.at(-1)!.x).toBeGreaterThanOrEqual(right)
      previous = current
    })

    // Twelve more samples: 32 of them, all but the newest second or so on
    // screen, where the first twenty were.
    expect(previous).toHaveLength(32)
    expect(span()).toBeGreaterThan(29.5)
    expect(span()).toBeLessThan(31)
  })

  it('stops widening at the window and scrolls on from there', () => {
    // Five seconds short of the 5 m window.
    const live = liveStore(295)
    const container = renderChart(live.store)
    const plot = plotBox(container)
    const pxPerMs = plot.width / FIVE_MINUTES

    const spacing = () => {
      const f = frame(container)
      return (f.at(-1)!.x - f[0].x) / (f.length - 1) / 1000
    }
    // Still widening: the samples crowd closer than the window will hold them.
    expect(spacing()).toBeGreaterThan(pxPerMs * 1.001)
    play(10_000, live.deliver, () => {
      expect(spacing()).toBeGreaterThanOrEqual(pxPerMs - 1e-9)
    })
    // The window is full: the scale holds and the oldest samples leave on the left.
    expect(spacing()).toBeCloseTo(pxPerMs, 9)
    expect(frame(container)[0].x).toBeLessThan(plot.x)
  })

  it('holds the line still while the page is being edited', () => {
    const live = liveStore(330)
    const tree = (moving: boolean) => (
      <MetricsStoreContext.Provider value={live.store}>
        <LiveMotionContext.Provider value={moving}>
          <GpuChart />
        </LiveMotionContext.Provider>
      </MetricsStoreContext.Provider>
    )
    const { container, rerender } = render(tree(true))
    act(() => vi.advanceTimersByTime(500))

    rerender(tree(false))
    const frozen = frame(container)
    act(() => {
      live.push()
      vi.advanceTimersByTime(3000)
    })
    expect(frame(container)).toEqual(frozen)

    // Back to live: the sample that arrived meanwhile is drawn, and the line
    // scrolls on.
    rerender(tree(true))
    act(() => vi.advanceTimersByTime(FRAME_MS))
    const resumed = frame(container)
    expect(resumed.at(-1)!.value).toBeCloseTo(valueOf(330), 1)
    act(() => vi.advanceTimersByTime(FRAME_MS * 4))
    expect(frame(container).at(-1)!.x).toBeLessThan(resumed.at(-1)!.x)
  })

  it('steps once per sample, ending at the newest, under reduced motion', () => {
    reduceMotion()
    const live = liveStore(330)
    const container = renderChart(live.store)
    const plot = plotBox(container)
    const before = frame(container)
    expect(before.at(-1)!.x).toBeCloseTo(plot.x + plot.width)

    // Time passing alone moves nothing; a sample steps the line by one second.
    act(() => vi.advanceTimersByTime(900))
    expect(frame(container)).toEqual(before)
    act(() => {
      live.push()
      vi.advanceTimersByTime(FRAME_MS)
    })
    const after = frame(container)
    expect(after.at(-1)!.x).toBeCloseTo(plot.x + plot.width)
    expect(after.at(-2)!.x).toBeCloseTo(before.at(-1)!.x - plot.width / 300)
  })
})
