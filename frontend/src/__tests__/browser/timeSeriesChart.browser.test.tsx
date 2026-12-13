import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { TimeSeriesChart } from '@/components/charts/TimeSeriesChart'
import { TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'

// The time axis, measured. This project runs no Tailwind build, so the box the
// chart fills is sized here.

const T0 = Date.UTC(2026, 11, 13, 12, 0, 0) // a whole hour
const NEWEST = T0 + 599_000

/** One sample a second from T0 up to and including `to`. */
const samples = (to: number) =>
  Array.from({ length: (to - T0) / 1000 + 1 }, (_, i) => ({ timestamp: T0 + i * 1000, value: i % 7 }))

function Box({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ width: 600, height: 240, display: 'flex', flexDirection: 'column' }}>
      <style>{'[data-slot="chart"] { height: 200px; width: 600px; }'}</style>
      {children}
    </div>
  )
}

/** The plot area, from the clip rect each line is drawn through. */
async function plotOf(container: HTMLElement) {
  const rect = await waitFor(() => {
    const r = container.querySelector('.recharts-line clipPath rect')
    expect(r).not.toBeNull()
    return r!
  })
  return { x: Number(rect.getAttribute('x')), width: Number(rect.getAttribute('width')) }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the time axis of a chart', () => {
  it.each([
    ['5m', 120_000],
    ['10m', 300_000],
    ['15m', 300_000],
  ] as const)('spans the %s window, ends at the newest sample, and labels round minutes', async (window, tickMs) => {
    const spanMs = TIME_WINDOW_SECONDS[window as TimeWindow] * 1000
    const left = NEWEST - spanMs
    const at = (t: number, plot: { x: number; width: number }) => plot.x + ((t - left) / spanMs) * plot.width
    const { container } = render(
      <Box>
        <TimeSeriesChart
          window={window}
          data={samples(NEWEST)}
          events={[
            { timestamp: NEWEST - spanMs / 2, type: 'thermal', detail: '' },
            { timestamp: left - 5_000, type: 'xid', detail: '' }, // before the window
          ]}
          requests={[{ start: NEWEST - spanMs * 0.75, end: NEWEST - spanMs * 0.5, tps: 1, ttft: 1 }]}
        />
      </Box>,
    )
    const plot = await plotOf(container)

    // Overlays sit at their instants; the one before the window is not drawn.
    const lines = container.querySelectorAll('.recharts-reference-line-line')
    expect(lines).toHaveLength(1)
    expect(Number(lines[0].getAttribute('x1'))).toBeCloseTo(at(NEWEST - spanMs / 2, plot), 0)
    const area = (container.querySelector('.recharts-reference-area-rect') as SVGGraphicsElement).getBBox()
    expect(area.x).toBeCloseTo(at(NEWEST - spanMs * 0.75, plot), 0)
    expect(area.x + area.width).toBeCloseTo(at(NEWEST - spanMs * 0.5, plot), 0)

    // Labels on every round tick inside the window, once each.
    const expected: number[] = []
    for (let t = Math.ceil(left / tickMs) * tickMs; t <= NEWEST; t += tickMs) expected.push(t)
    const labels = [...container.querySelectorAll('.recharts-xAxis-tick-labels text')]
    expect(labels.map((l) => Number(l.getAttribute('x')))).toEqual(
      expected.map((t) => expect.closeTo(at(t, plot), 0)),
    )
    expect(new Set(labels.map((l) => l.textContent)).size).toBe(expected.length)

    // The line runs past both edges of the plot (it is clipped there).
    const path = (container.querySelector('.recharts-line-curve') as SVGGraphicsElement).getBBox()
    expect(path.x).toBeLessThanOrEqual(plot.x)
    expect(path.x + path.width).toBeGreaterThanOrEqual(plot.x + plot.width)
  })

  it('ends a series that stopped early where its data ends', async () => {
    const { container } = render(
      <Box>
        <TimeSeriesChart
          window="5m"
          series={[
            { data: samples(NEWEST), label: 'A', color: '#76B900' },
            { data: samples(NEWEST - 100_000), label: 'B', color: '#3b82f6' },
          ]}
        />
      </Box>,
    )
    const plot = await plotOf(container)
    const curves = container.querySelectorAll('.recharts-line-curve')
    const b = (curves[1] as SVGGraphicsElement).getBBox()
    // B's last sample (499 s) is in the 495..500 s bucket, drawn at its end.
    const end = T0 + 500_000
    expect(b.x + b.width).toBeCloseTo(plot.x + ((end - (NEWEST - 300_000)) / 300_000) * plot.width, 0)
  })

  it('slides each update in from where the last one left the plot, over the time it covers', async () => {
    const { container, rerender } = render(
      <Box>
        <TimeSeriesChart window="5m" data={samples(NEWEST)} />
      </Box>,
    )
    const plot = await plotOf(container)
    const animate = vi.spyOn(Element.prototype, 'animate')
    rerender(
      <Box>
        <TimeSeriesChart window="5m" data={samples(NEWEST + 2_000)} />
      </Box>,
    )
    const px = (2_000 / 300_000) * plot.width
    const calls = animate.mock.calls.map((call, i) => ({ el: animate.mock.contexts[i] as Element, call }))
    const line = calls.find(({ el }) => el.matches('.recharts-line'))!
    expect(line.call[0]).toEqual([
      { transform: `translateX(${px}px)` },
      { transform: 'translateX(0px)' },
    ])
    expect(line.call[1]).toMatchObject({ duration: 2_000 })
    // The clip rect goes the other way, so the plot's edges stay put.
    const clip = calls.find(({ el }) => el.matches('clipPath rect'))!
    expect(clip.call[0]).toEqual([
      { transform: `translateX(${-px}px)` },
      { transform: 'translateX(0px)' },
    ])
    expect(calls.some(({ el }) => el.matches('.recharts-xAxis-tick-labels'))).toBe(true)
  })

  it('snaps instead of sliding under reduced motion, or after a jump longer than a bucket', async () => {
    const chart = (to: number) => (
      <Box>
        <TimeSeriesChart window="5m" data={samples(to)} />
      </Box>
    )
    const { container, rerender } = render(chart(NEWEST))
    await plotOf(container)
    const animate = vi.spyOn(Element.prototype, 'animate')

    rerender(chart(NEWEST + 6_000)) // the 5m window's buckets are 5 s
    expect(animate).not.toHaveBeenCalled()

    const real = window.matchMedia.bind(window)
    vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
      Object.defineProperty(real(query), 'matches', { value: query.includes('reduce') }),
    )
    rerender(chart(NEWEST + 8_000))
    expect(animate).not.toHaveBeenCalled()
  })
})
