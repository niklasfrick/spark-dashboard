import type { ComponentProps } from 'react'
import { describe, it, expect } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { TimeSeriesChart } from '../components/charts/TimeSeriesChart'
import { MetricsStoreContext } from '../hooks/useMetricsStore'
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

/** The vertices of the chart's first line, in chart pixels. */
function vertices(container: HTMLElement): Array<[number, number]> {
  const d = container.querySelector('.recharts-line-curve')?.getAttribute('d') ?? ''
  return [...d.matchAll(/[ML]([-\d.e]+),([-\d.e]+)/g)].map((m) => [Number(m[1]), Number(m[2])])
}

/** The plot area, as the clip rect the line is drawn through. */
function plotArea(container: HTMLElement): { x: number; width: number } {
  const rect = container.querySelector('clipPath[id^="clipPath-"] rect')
  return { x: Number(rect?.getAttribute('x')), width: Number(rect?.getAttribute('width')) }
}

/** A snapshot at `ts` with every hardware reading present and no engines. */
function snapshotAt(ts: number): MetricsSnapshot {
  return {
    timestamp_ms: ts,
    gpu: {
      index: 0,
      name: 'GPU 0',
      utilization_percent: 50,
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

describe('TimeSeriesChart time axis', () => {
  const T = 1_700_000_300_000
  const FIVE_MINUTES = 300_000

  it('spans the panel window and ends at the newest sample', () => {
    const data = [
      { timestamp: T - 60_000, value: 10 },
      { timestamp: T, value: 20 },
    ]
    const { container } = render(<TimeSeriesChart window="5m" data={data} yDomain={[0, 100]} />)
    const plot = plotArea(container)
    const [first, last] = vertices(container)

    expect(last[0]).toBeCloseTo(plot.x + plot.width)
    expect(first[0]).toBeCloseTo(plot.x + plot.width * (1 - 60_000 / FIVE_MINUTES))
  })

  it('ends at the newest sample on the page, not the series own', () => {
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
    const plot = plotArea(container)
    const last = vertices(container).at(-1)!

    expect(last[0]).toBeCloseTo(plot.x + plot.width * (1 - 60_000 / FIVE_MINUTES))
  })

  it('does not stretch the axis to points older than the window', () => {
    const data = [
      { timestamp: T - 400_000, value: 10 },
      { timestamp: T, value: 20 },
    ]
    const { container } = render(<TimeSeriesChart window="5m" data={data} yDomain={[0, 100]} />)
    const plot = plotArea(container)
    const [stale, newest] = vertices(container)

    // The stale point sits at its own time, left of the plot, where the clip
    // hides it, instead of widening the axis to reach it.
    expect(stale[0]).toBeCloseTo(plot.x - plot.width * (100_000 / FIVE_MINUTES))
    expect(newest[0]).toBeCloseTo(plot.x + plot.width)
  })
})
