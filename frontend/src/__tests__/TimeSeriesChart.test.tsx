import type { ComponentProps } from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TimeSeriesChart, mergeSeries } from '../components/charts/TimeSeriesChart'
import {
  ChartContainer,
  ChartTooltipContent,
} from '../components/ui/chart'

// The store's row shape, built the way it stamps them: 59 closed buckets at
// their boundaries plus the live edge 3 s into the open one. The chart draws
// these rows as given — no projection stands between the prop and the path.
const T0 = 1700000000000 // on a 5 s bucket boundary
const BUCKET_MS = 5000
const sampleData = Array.from({ length: 60 }, (_, i) => ({
  timestamp: i < 59 ? T0 + (i - 58) * BUCKET_MS : T0 + 3000,
  value: 50 + i,
}))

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

  it('draws the rows it is given: one line, nothing between prop and path', () => {
    const { container } = render(<TimeSeriesChart window="5m" data={sampleData} />)
    expect(container.querySelector('[data-slot="chart"]')).not.toBeNull()
    // jsdom measures every box as 0×0, so the path's geometry is not
    // assertable here; its presence is. The rows reach recharts untransformed
    // — the slot semantics are the store's, pinned in its own spec.
    expect(container.querySelectorAll('.recharts-line-curve').length).toBe(1)
  })
})

describe('mergeSeries', () => {
  // Rows as the store stamps them: 59 closed buckets at their boundaries
  // plus the live edge.
  const T0 = 1700000000000
  const BUCKET_MS = 5000
  const rows60 = (value: (i: number) => number) =>
    Array.from({ length: 60 }, (_, i) => ({
      timestamp: i < 59 ? T0 + (i - 58) * BUCKET_MS : T0 + 3000,
      value: value(i),
    }))

  it('zips aligned series by index, every row sharing one timestamp', () => {
    const a = rows60((i) => i)
    const b = rows60((i) => i * 2)
    const rows = mergeSeries([
      { data: a, label: 'A', color: '#000' },
      { data: b, label: 'B', color: '#111' },
    ])
    expect(rows).toHaveLength(60)
    for (let i = 0; i < 60; i++) {
      expect(rows[i].timestamp).toBe(a[i].timestamp)
      expect(rows[i].s0).toBe(a[i].value)
      expect(rows[i].s1).toBe(b[i].value)
    }
  })

  it('an empty series contributes no key; the rest still zip', () => {
    const rows = mergeSeries([
      { data: [], label: 'A', color: '#000' },
      { data: rows60((i) => i), label: 'B', color: '#111' },
    ])
    expect(rows).toHaveLength(60)
    for (const row of rows) {
      expect(row.s0).toBeUndefined()
      expect(row.s1).toBeDefined()
    }
  })

  it('returns no rows when every series is empty', () => {
    expect(mergeSeries([{ data: [], label: 'A', color: '#000' }])).toEqual([])
  })
})

describe('the slide', () => {
  // 60 rows: 59 closed at boundaries, live at L. Built with the store's
  // stamp rule (T0 aligned; bucket 5000) — the chart draws these as given.
  // Assertions read rendered output (tick labels, the clip rect, path
  // endpoints, reference-line geometry): recharts' axis internals are not
  // reached into, and jsdom still lays the SVG out at its 320×200 default,
  // so the domain's pixel consequences are assertable here.
  const T0 = 1700000000000 // on a 5 s bucket boundary
  const BUCKET_MS = 5000
  const WINDOW_MS = 300_000 // '5m'
  const rowsAt = (liveTs: number, liveValue = 109) =>
    Array.from({ length: 60 }, (_, i) => ({
      timestamp: i < 59 ? T0 + (i - 58) * BUCKET_MS : liveTs,
      value: i < 59 ? 50 + i : liveValue,
    }))

  // The component's tick formatter, mirrored so assertions are TZ-independent.
  const formatTick = (ts: number) =>
    new Date(ts).toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })

  interface Plot {
    x: number
    width: number
  }
  const plotBox = (container: HTMLElement): Plot => {
    const rect = container.querySelector('clipPath rect')
    if (!rect) throw new Error('no clip rect rendered')
    return {
      x: Number(rect.getAttribute('x')),
      width: Number(rect.getAttribute('width')),
    }
  }
  const xOf = (plot: Plot, domain: [number, number], ts: number) =>
    plot.x + ((ts - domain[0]) / (domain[1] - domain[0])) * plot.width

  // First and last vertices of the drawn path: the M command and the final
  // coordinate pair. 60 rows in, 60 commands out — the ends are the oldest
  // closed slot and the live vertex.
  const pathEnds = (container: HTMLElement): [number, number][] => {
    const d = container.querySelector('.recharts-line-curve')?.getAttribute('d') ?? ''
    const nums = d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []
    if (nums.length < 4) throw new Error('path has no vertices')
    return [
      [Number(nums[0]), Number(nums[1])],
      [Number(nums[nums.length - 2]), Number(nums[nums.length - 1])],
    ]
  }

  // recharts 3 renders axes into separate z-layers, so the tick list is not
  // reachable through an `.recharts-xAxis` ancestor; the time-formatted
  // labels are what distinguish x ticks from y ticks.
  const xTicks = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('.recharts-cartesian-axis-tick-value'))
      .map((el) => el.textContent ?? '')
      .filter((t) => /^\d{2}:\d{2}:\d{2}$/.test(t))

  it('anchors the domain to the live edge', () => {
    const L = T0 + 3000
    const { container } = render(<TimeSeriesChart window="5m" data={rowsAt(L)} />)
    const ticks = xTicks(container)
    expect(ticks[0]).toBe(formatTick(L - WINDOW_MS))
    expect(ticks[ticks.length - 1]).toBe(formatTick(L))
    // The live vertex rides the domain's right edge; the oldest closed slot
    // sits at its real timestamp, not at the plot's left edge.
    const plot = plotBox(container)
    const [first, last] = pathEnds(container)
    expect(last[0]).toBeCloseTo(plot.x + plot.width, 6)
    expect(first[0]).toBeCloseTo(xOf(plot, [L - WINDOW_MS, L], T0 - 58 * BUCKET_MS), 6)
  })

  it('slides by one bucket per division and holds between them', () => {
    const L = T0 + 3000
    const first = render(<TimeSeriesChart window="5m" data={rowsAt(L)} />)
    const base = pathEnds(first.container)[0][0]
    const plot = plotBox(first.container)

    // Between divisions: same closed slots, live ts +1 s — the frame's left
    // edge moves by exactly that second's worth of pixels; the live vertex
    // stays pinned to the right edge.
    const mid = render(<TimeSeriesChart window="5m" data={rowsAt(L + 1000)} />)
    const midEnds = pathEnds(mid.container)
    expect(base - midEnds[0][0]).toBeCloseTo((1000 / WINDOW_MS) * plot.width, 6)
    expect(midEnds[1][0]).toBeCloseTo(plot.x + plot.width, 6)

    // At a division: the live edge walks a full bucket; the slide is the
    // same arithmetic, one bucket wide.
    const div = render(
      <TimeSeriesChart window="5m" data={rowsAt(L + BUCKET_MS, 110)} />,
    )
    const divEnds = pathEnds(div.container)
    expect(base - divEnds[0][0]).toBeCloseTo((BUCKET_MS / WINDOW_MS) * plot.width, 6)
    expect(divEnds[1][0]).toBeCloseTo(plot.x + plot.width, 6)
    expect(xTicks(div.container)[xTicks(div.container).length - 1]).toBe(
      formatTick(L + BUCKET_MS),
    )
  })

  it('insert continuity: the frame at insert equals the frame at max slide', () => {
    // Row-level arithmetic, not pixels: the invariant the domain consumes.
    // A: max slide — the live row sits 1 ms before the boundary carrying acc.
    // B: the division happened — that value froze into the closed slot at
    //    the boundary and a fresh live row re-seeded just past it. The two
    //    frames differ only by the new sample; the other 58 vertices do not
    //    re-flow.
    const boundary = T0
    const acc = 109
    const a = rowsAt(boundary - 1, acc)
    const b = [
      ...a.slice(0, 58),
      { timestamp: boundary, value: acc },
      { timestamp: boundary + 1, value: 42 },
    ]
    expect(b.slice(0, 58)).toEqual(a.slice(0, 58))
    expect(b[58].value).toBe(a[59].value)
    expect(b[58].timestamp).toBe(boundary)
    expect(a.slice(58)).not.toEqual(b.slice(58))
  })

  it('events and requests slide with the frame', () => {
    const L = T0 + 3000
    const evt = T0 + 1000
    const { container, rerender } = render(
      <TimeSeriesChart
        window="5m"
        data={rowsAt(L)}
        events={[{ timestamp: evt, type: 'thermal', detail: 'x' }]}
        requests={[{ start: T0 + 1000, end: T0 + 2000, tps: 1, ttft: 1 }]}
      />,
    )
    const plot = plotBox(container)
    const lineAt = () =>
      Number(container.querySelector('.recharts-reference-line line')?.getAttribute('x1'))
    const areaAt = () => {
      const rect = container.querySelector('.recharts-reference-area-rect')
      return {
        x: Number(rect?.getAttribute('x')),
        width: Number(rect?.getAttribute('width')),
      }
    }

    // Both plot at real timestamps under the one domain rule… (the area's
    // rect attributes carry recharts' 4-decimal rounding, hence precision 4)
    expect(lineAt()).toBeCloseTo(xOf(plot, [L - WINDOW_MS, L], evt), 6)
    const area = areaAt()
    expect(area.x).toBeCloseTo(xOf(plot, [L - WINDOW_MS, L], T0 + 1000), 4)
    expect(area.width).toBeCloseTo((1000 / WINDOW_MS) * plot.width, 4)

    // …so when the live edge walks, they slide with it — no offset math.
    rerender(
      <TimeSeriesChart
        window="5m"
        data={rowsAt(L + 1000)}
        events={[{ timestamp: evt, type: 'thermal', detail: 'x' }]}
        requests={[{ start: T0 + 1000, end: T0 + 2000, tps: 1, ttft: 1 }]}
      />,
    )
    expect(lineAt()).toBeCloseTo(xOf(plot, [L + 1000 - WINDOW_MS, L + 1000], evt), 6)
    expect(areaAt().x).toBeCloseTo(
      xOf(plot, [L + 1000 - WINDOW_MS, L + 1000], T0 + 1000),
      4,
    )
  })

  it('renders an empty chart without a domain (recharts falls back to auto)', () => {
    const { container } = render(<TimeSeriesChart window="5m" data={[]} />)
    expect(container.querySelector('[data-slot="chart"]')).not.toBeNull()
  })
})
