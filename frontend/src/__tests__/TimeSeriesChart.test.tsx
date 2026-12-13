import type { ComponentProps } from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TimeSeriesChart, projectSlots, mergeSeries } from '../components/charts/TimeSeriesChart'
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

  it('renders without crashing with events', () => {
    const events = [
      {
        timestamp: 1700000001000,
        type: 'thermal',
        detail: 'Thermal throttling active',
      },
    ]
    const { container } = render(
      <TimeSeriesChart window="5m" data={sampleData} events={events} />,
    )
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

  it('renders without crashing with requests', () => {
    const requests = [
      {
        start: 1700000000000,
        end: 1700000002000,
        tps: 25.5,
        ttft: 120,
      },
    ]
    const { container } = render(
      <TimeSeriesChart window="5m" data={sampleData} requests={requests} />,
    )
    const chart = container.querySelector('[data-slot="chart"]')
    expect(chart).not.toBeNull()
  })
})

describe('projectSlots', () => {
  // 5-minute window at 1 Hz: bucketMs 5000, five raw samples per bucket.
  const T0 = 1700000000000 // on a bucket boundary (divisible by 5000)
  const MID = 1700000003000 // 3000 ms into a bucket
  const BUCKET = 5000

  const at1Hz = (n: number, base = MID) =>
    Array.from({ length: n }, (_, i) => ({
      timestamp: base + i * 1000,
      value: i,
    }))

  it('returns no slots for empty input', () => {
    expect(projectSlots([], BUCKET)).toEqual([])
  })

  it('projects exactly 63 slots (60 visible plus slack) for a dense 1 Hz series', () => {
    expect(projectSlots(at1Hz(600), BUCKET)).toHaveLength(63)
  })

  it('stability: appending a sample inside the open bucket changes only slot 62', () => {
    // Every slot used to re-pick on every render because the bucket
    // boundaries followed the newest timestamp.
    const data = at1Hz(600)
    const before = projectSlots(data, BUCKET)
    // Newest sample sits 2000 ms into its bucket; +1 s stays inside it.
    const after = projectSlots(
      [...data, { timestamp: 1700000603000, value: 600 }],
      BUCKET,
    )
    for (let i = 0; i < 62; i++) {
      expect(after[i]).toEqual(before[i])
    }
    expect(after[62]).not.toEqual(before[62])
  })

  it('translation: the sample that opens the next bucket shifts every slot left by one', () => {
    const data = at1Hz(600)
    const before = projectSlots(data, BUCKET)
    // +3000 ms from the newest sample lands exactly on the next boundary.
    const after = projectSlots(
      [...data, { timestamp: 1700000605000, value: 600 }],
      BUCKET,
    )
    // Direction: new slot i holds what old slot i+1 held.
    // The inverse assertion reads as 62 spurious failures.
    for (let i = 0; i < 62; i++) {
      expect(after[i]).toEqual(before[i + 1])
    }
  })

  it('reduces a bucket with the upward-biased accumulator seeded with its first sample', () => {
    const values = [50, 9999, 60, 61, 62]
    const data = values.map((v, i) => ({ timestamp: MID + i * 100, value: v }))
    // All five samples share one bucket (3000..3400 ms into it).
    const out = projectSlots(data, BUCKET)
    // Recomputed here rather than hardcoded:
    let acc = values[0]
    for (const v of values.slice(1)) {
      const alpha = v > acc ? 0.5 : 0.2
      acc += alpha * (v - acc)
    }
    expect(out[62]?.value).toBeCloseTo(acc, 10)
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    expect(out[62]?.value).toBeGreaterThan(mean) // biased upward...
    expect(out[62]?.value).toBeLessThan(9999) // ...but not a peak picker
    expect(out[62]?.timestamp).toBe(data[4].timestamp) // newest raw instant
  })

  it('puts a lone sample in its own bucket and back-fills everything before it', () => {
    const sample = { timestamp: MID, value: 42 }
    const out = projectSlots([sample], BUCKET)
    expect(out).toHaveLength(63)
    expect(out[62]).toEqual(sample) // seed value, own timestamp
    const firstBucket = Math.floor(MID / BUCKET) - 62
    expect(out[0]).toEqual({ timestamp: firstBucket * BUCKET, value: 42 })
    for (let i = 0; i < 62; i++) {
      expect(out[i]?.value).toBe(42)
    }
  })

  it('holds 63 slots when the poll rate is wider than the bucket (sparse series)', () => {
    // 15 samples 20 s apart — each lands alone in its own 5 s bucket, with
    // empty buckets between them. Carry-forward alone used to yield 57.
    const sparse = Array.from({ length: 15 }, (_, i) => ({
      timestamp: MID + i * 20000,
      value: i,
    }))
    const out = projectSlots(sparse, BUCKET)
    expect(out).toHaveLength(63)
    expect(out[62]).toEqual({ timestamp: sparse[14].timestamp, value: 14 })
  })

  it('holds 63 slots when 300 samples land inside a single bucket (fast poll)', () => {
    // T0 is bucket-aligned; 300 samples at 10 ms span 2.99 s < 5 s.
    const dense = Array.from({ length: 300 }, (_, i) => ({
      timestamp: T0 + i * 10,
      value: i,
    }))
    const out = projectSlots(dense, BUCKET)
    expect(out).toHaveLength(63)
    expect(out[62]?.timestamp).toBe(dense[299].timestamp)
    let acc = dense[0].value
    for (const p of dense.slice(1)) {
      acc += (p.value > acc ? 0.5 : 0.2) * (p.value - acc)
    }
    expect(out[62]?.value).toBeCloseTo(acc, 6)
    expect(out[0]?.value).toBe(dense[0].value) // back-filled
  })

  it('carries the last value and timestamp across empty buckets (mid-window gap)', () => {
    // Buckets 0 and 1 filled at 1 Hz, buckets 2..5 empty, bucket 6 filled.
    const filled = (b: number) =>
      Array.from({ length: 5 }, (_, k) => ({
        timestamp: T0 + b * BUCKET + k * 1000,
        value: b * 100 + k,
      }))
    const out = projectSlots([...filled(0), ...filled(1), ...filled(6)], BUCKET)
    expect(out).toHaveLength(63)
    // Slot 62 is bucket 6; slot 57 is bucket 1 (last filled before the gap);
    // slots 58..61 (buckets 2..5) repeat bucket 1's value and timestamp.
    expect(out[57]?.timestamp).toBe(T0 + BUCKET + 4000)
    for (let i = 58; i <= 61; i++) {
      expect(out[i]).toEqual(out[57])
    }
  })
})

describe('mergeSeries', () => {
  const T0 = 1700000000000
  const dense = Array.from({ length: 600 }, (_, i) => ({
    timestamp: T0 + i * 1000,
    value: i,
  }))

  it('produces exactly 63 rows for aligned series', () => {
    const rows = mergeSeries(
      [
        { data: dense, label: 'A', color: '#000' },
        { data: dense.map((p) => ({ ...p, value: p.value * 2 })), label: 'B', color: '#111' },
      ],
      5000,
    )
    expect(rows).toHaveLength(63)
    for (const row of rows) {
      expect(row.s0).toBeDefined()
      expect(row.s1).toBeDefined()
    }
    // Row timestamp = newest raw instant in the slot's bucket.
    expect(rows[62].timestamp).toBe(dense[599].timestamp)
    const firstBucket = Math.floor(dense[599].timestamp / 5000) - 62
    const newestInFirst = dense
      .filter((p) => Math.floor(p.timestamp / 5000) === firstBucket)
      .at(-1)!
    expect(rows[0].timestamp).toBe(newestInFirst.timestamp)
  })

  it('keeps complete closed rows when one series has gaps, and ends each line at its own newest sample', () => {
    const gapped = dense.filter((_, i) => i % 2 === 0)
    const rows = mergeSeries(
      [
        { data: dense, label: 'A', color: '#000' },
        { data: gapped, label: 'B', color: '#111' },
      ],
      5000,
    )
    expect(rows).toHaveLength(64)
    for (const row of rows.slice(0, 62)) {
      expect(row.s0).toBeDefined()
      expect(row.s1).toBeDefined()
    }
    expect(rows.slice(62)).toEqual([
      { timestamp: T0 + 598000, x: T0 + 598000, s1: 598 },
      { timestamp: T0 + 599000, x: T0 + 599000, s0: 599 },
    ])
  })

  it('ends every line at its newest raw sample, on the right edge of the axis', () => {
    // The open bucket (595..599 s) holds a spike; the tip is the raw newest reading, not the smoothed bucket.
    const a = dense.map((p, i) => ({ ...p, value: i >= 595 ? [10, 90, 20, 30, 40][i - 595] : 10 }))
    const b = dense.map((p) => ({ ...p, value: 7 }))
    const rows = mergeSeries(
      [
        { data: a, label: 'A', color: '#000' },
        { data: b, label: 'B', color: '#111' },
      ],
      5000,
    )
    const newest = dense[599].timestamp
    expect(rows.at(-1)).toEqual({ timestamp: newest, x: newest, s0: 40, s1: 7 })
    expect(Math.max(...rows.map((r) => r.x))).toBe(newest)
  })

  it('changes only the tip when a sample lands in the open bucket', () => {
    const before = mergeSeries([{ data: dense.slice(0, 598), label: 'A', color: '#000' }], 5000)
    const after = mergeSeries([{ data: dense.slice(0, 599), label: 'A', color: '#000' }], 5000)
    expect(after.slice(0, -1)).toEqual(before.slice(0, -1))
    expect(after.at(-1)).toEqual({ timestamp: T0 + 598000, x: T0 + 598000, s0: 598 })
  })

  it('ends a series that stopped early at its own newest sample', () => {
    // A runs to t=299 s; B stops at t=199 s (the store drops null samples,
    // so B simply has no newer points). Slot 62 is A's newest bucket.
    const a = dense.slice(0, 300)
    const b = dense.slice(0, 200).map((p) => ({ ...p, value: 1000 + p.value }))
    const rows = mergeSeries(
      [
        { data: a, label: 'A', color: '#000' },
        { data: b, label: 'B', color: '#111' },
      ],
      5000,
    )
    expect(rows).toHaveLength(64)
    // 199 s lies in slot 42 (195..199 s): B's tip stands in for it, ahead of A's row for that bucket.
    expect(rows[42]).toEqual({ timestamp: T0 + 199000, x: T0 + 199000, s1: 1199 })
    expect(rows.at(-1)).toEqual({ timestamp: T0 + 299000, x: T0 + 299000, s0: 299 })
    // B draws nothing after its last sample: no frozen value at the right edge.
    for (const row of rows.slice(43)) {
      expect(row.s0).toBeDefined()
      expect(row.s1).toBeUndefined()
    }
  })

  it('returns no rows when every series is empty', () => {
    expect(mergeSeries([{ data: [], label: 'A', color: '#000' }], 5000)).toEqual([])
  })

  it('places closed buckets at their ends and the tip at the newest sample, with slack past the left edge', () => {
    const rows = mergeSeries([{ data: dense, label: 'A', color: '#000' }], 5000)
    const newest = dense[599].timestamp // T0 + 599 s, inside the 595..600 s bucket
    rows.slice(0, -1).forEach((row, i) => expect(row.x).toBe(T0 + 600000 - (62 - i) * 5000))
    expect(rows.at(-1)!.x).toBe(newest)
    // The plot shows [newest - 300 s, newest]; the line must reach past its left edge.
    expect(rows[0].x).toBeLessThanOrEqual(newest - 300000)
  })

  it('keeps exactly 63 rows when two series burst at different instants in one bucket', () => {
    const a = Array.from({ length: 600 }, (_, i) => ({
      timestamp: T0 + i * 1000,
      value: 10,
    }))
    const b = a.map((p) => ({ ...p }))
    a[300].value = 9999 // T0 is bucket-aligned: indices 300..304 share one bucket
    b[302].value = 8888 // 2 s later — same bucket, different instant
    const rows = mergeSeries(
      [
        { data: a, label: 'A', color: '#000' },
        { data: b, label: 'B', color: '#111' },
      ],
      5000,
    )
    expect(rows).toHaveLength(63)
    // That bucket is slot 3 of this window; the row timestamp is the newest
    // raw instant across the series in it.
    expect(rows[3].timestamp).toBe(T0 + 304000)
    // Both lines are the bucket's smoothed value: above the baseline, below
    // the raw peak — a biased smoother, not a peak picker.
    expect(rows[3].s0).toBeGreaterThan(10)
    expect(rows[3].s0).toBeLessThan(9999)
    expect(rows[3].s1).toBeGreaterThan(10)
    expect(rows[3].s1).toBeLessThan(8888)
  })
})
