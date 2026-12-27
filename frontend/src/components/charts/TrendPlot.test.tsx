import { Profiler, type ComponentProps } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionLostContext } from '@/hooks/useConnectionLost'
import { LiveMotionContext } from '@/hooks/useLiveMotion'
import { MetricsStoreContext } from '@/hooks/useMetricsStore'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { MetricsHistoryStore } from '@/lib/metricsHistoryStore'
import { makeReading } from '@/test/readings'
import { snapshotAt } from '@/test/snapshot'
import type { MetricsSnapshot } from '@/types/metrics'
import { TrendPlot } from './TrendPlot'

const T0 = 1_700_000_000_000
const FRAME_MS = 16
/** Never a whole number, so no rounding is undone. */
const valueOf = (i: number) => ((i * 37) % 80) + 5.5

const reading = (value: number, over: Partial<SeriesReading> = {}) =>
  makeReading({ now: { state: 'value', value }, ...over })

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'setTimeout',
      'clearTimeout',
      'performance',
      'Date',
    ],
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A store that got one sample a second until now, and a way to give it more. */
function storeOf(count: number, sample: (i: number) => MetricsSnapshot) {
  const store = new MetricsHistoryStore()
  const now = performance.now()
  for (let i = 0; i < count; i++) store.ingest(sample(i), now - (count - 1 - i) * 1000)
  let next = count
  return {
    store,
    land() {
      act(() => store.ingest(sample(next++)))
    },
  }
}

const utilization = (count: number, value = valueOf) =>
  storeOf(count, (i) => snapshotAt(T0 + i * 1000, value(i)))

type Props = Partial<ComponentProps<typeof TrendPlot>>

function plot(store: MetricsHistoryStore, props: Props = {}, live = true) {
  return (
    <MetricsStoreContext.Provider value={store}>
      <LiveMotionContext.Provider value={live}>
        <TrendPlot
          form="line"
          readings={[reading(50)]}
          window="5m"
          size={{ width: 400, height: 200 }}
          whole={null}
          label="GPU utilization, last 5 minutes"
          {...props}
        />
      </LiveMotionContext.Provider>
    </MetricsStoreContext.Provider>
  )
}

function frames(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

const marks = (container: HTMLElement) => container.querySelector('[data-marks]')!
const offset = (container: HTMLElement) =>
  Number(marks(container).getAttribute('transform')!.split(',')[4])
const linePath = (container: HTMLElement) =>
  marks(container).querySelector('[class~="stroke-(--c)"]')!.getAttribute('d')!
const vertices = (d: string) => d.slice(1).split('L')
const filled = (container: HTMLElement, fill: string) =>
  [...container.querySelectorAll('[data-marks] path')].some(
    (path) => path.getAttribute('d') && fill.split(' ').every((name) => path.classList.contains(name)),
  )

describe('a trend in motion', () => {
  it('scrolls by a transform alone between two samples', () => {
    const { store } = utilization(330)
    const rendered = vi.fn()
    const { container } = render(
      <Profiler id="plot" onRender={rendered}>
        {plot(store)}
      </Profiler>,
    )
    const [drawn, from] = [linePath(container), offset(container)]
    rendered.mockClear()

    frames(400)

    // 388 px hold five minutes, so 0.4 s are half a pixel.
    expect(from - offset(container)).toBeGreaterThan(0.3)
    expect(from - offset(container)).toBeLessThan(0.7)
    expect(linePath(container)).toBe(drawn)
    expect(rendered).not.toHaveBeenCalled()
  })

  it('never changes a point of the line once its slice of time is over', () => {
    const live = utilization(330)
    const { container } = render(plot(live.store))
    const before = vertices(linePath(container))

    for (let i = 0; i < 6; i++) {
      frames(1000)
      live.land()
    }

    const after = new Set(vertices(linePath(container)))
    // All but the slice that was still filling, and the oldest, which aged out.
    expect(before.slice(6, -1).every((vertex) => after.has(vertex))).toBe(true)
  })

  it.each(['columns', 'heatmap'] as const)('never changes a finished slice of %s in view', (form) => {
    const live = utilization(1100)
    const { container } = render(plot(live.store, { form, window: '15m' }))
    const boxes = () =>
      [...marks(container).querySelectorAll('path')].flatMap(
        (path) => path.getAttribute('d')?.match(/M[^Z]+Z/g) ?? [],
      )
    /** Those that end right of the plot's left side. */
    const inView = (drawn: string[]) => {
      const [scale, , , , left] = marks(container).getAttribute('transform')!.slice(7).split(',')
      return drawn.filter((box) => Number(/H([\d.]+)/.exec(box)![1]) * Number(scale) > -Number(left))
    }

    for (let i = 0; i < 60; i++) {
      const before = boxes()
      frames(1000)
      live.land()
      const after = new Set(boxes())
      expect(before.length).toBeGreaterThan(10)
      expect(inView(before).filter((box) => !after.has(box))).toEqual([])
    }
  })

  it('draws only the slice of a heatmap that is still filling with each sample', () => {
    const live = utilization(1100)
    const { container } = render(plot(live.store, { form: 'heatmap', window: '15m' }))
    const drawn = new MutationObserver(() => {})
    drawn.observe(marks(container), {
      subtree: true,
      childList: true,
      attributeFilter: ['d'],
    })
    const slice = (box: string | null) => Number(/^M([\d.]+)/.exec(box ?? '')?.[1] ?? Infinity)
    for (let i = 0; i < 60; i++) {
      const newest = Math.max(
        ...[...marks(container).querySelectorAll('path')].flatMap((path) =>
          (path.getAttribute('d')?.match(/M[^Z]+Z/g) ?? []).map(slice),
        ),
      )
      drawn.takeRecords()
      live.land()
      for (const { type, target } of drawn.takeRecords()) {
        if (type === 'attributes') {
          expect(slice((target as Element).getAttribute('d'))).toBeGreaterThanOrEqual(newest)
        }
      }
    }
  })

  it('has every reading in a slice of a heatmap that closed between two renders', () => {
    const heat = (store: MetricsHistoryStore) => plot(store, { form: 'heatmap', window: '15m' })
    const cells = (container: HTMLElement) =>
      [...marks(container).querySelectorAll('path')].map((path) => [
        path.getAttribute('class'),
        path.getAttribute('d'),
      ])
    // Low until now and high from here on, so the slice that was open goes up a
    // step or more with what it still gets.
    const { store } = utilization(1100, () => 5)
    const { container } = render(heat(store))
    const before = cells(container)

    // A tab in the background draws once for all that came in meanwhile.
    act(() => {
      for (let i = 1100; i < 1130; i++) store.ingest(snapshotAt(T0 + i * 1000, 95))
    })

    expect(cells(container)).not.toEqual(before)
    expect(cells(container)).toEqual(cells(render(heat(store)).container))
  })

  it.each(['line', 'columns', 'heatmap'] as const)('moves %s by less than a pixel at a time', (form) => {
    const { store } = utilization(330)
    const { container } = render(plot(store, { form }))
    const from = offset(container)
    for (let at = from, i = 0; i < 60; i++) {
      frames(FRAME_MS)
      expect(at - offset(container)).toBeLessThanOrEqual(1 / 8)
      at = offset(container)
    }
    expect(from - offset(container)).toBeGreaterThan(1)
  })

  it('holds still while the page is edited', () => {
    const live = utilization(330)
    const { container, rerender } = render(plot(live.store))
    rerender(plot(live.store, {}, false))
    const [drawn, at] = [linePath(container), offset(container)]

    frames(3000)
    live.land()
    rerender(plot(live.store, {}, false))

    expect(linePath(container)).toBe(drawn)
    expect(offset(container)).toBe(at)
  })

  it('steps once a sample for an operator who asked for less motion', () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    const live = utilization(330)
    const { container } = render(plot(live.store))
    const at = offset(container)

    frames(900)
    expect(offset(container)).toBe(at)

    live.land()
    expect(at - offset(container)).toBeCloseTo((388 - 0) / 300, 0)
    expect(offset(container)).toBeLessThan(at)
  })
})

describe('a value beyond its limits', () => {
  const limits = { warning: 70, critical: 90 }
  const judged = (value: number) => [reading(value, { limits })]

  it('has colour only while it lasts', () => {
    // Beyond for a while, back in range, and beyond again until now.
    const values = (i: number) => (i < 100 || i >= 280 ? 80.5 : 40.5)
    const { store } = utilization(300, values)
    const { container, rerender } = render(plot(store, { readings: judged(80.5) }))
    expect(filled(container, 'fill-warn')).toBe(true)
    expect(filled(container, 'fill-crit')).toBe(false)

    // The excess drawn in colour starts with the running excursion.
    const warned = container.querySelector('[data-marks] .fill-warn')!.getAttribute('d')!
    expect(warned.match(/M/g)).toHaveLength(1)

    const over = utilization(300, (i) => (i < 100 ? 80.5 : 40.5))
    rerender(plot(over.store, { readings: judged(40.5) }))
    expect(filled(container, 'fill-warn')).toBe(false)
    expect(filled(container, 'fill-(--c) opacity-75')).toBe(true)
  })

  it('adds the critical colour above the critical limit', () => {
    const { store } = utilization(300, (i) => (i < 280 ? 40.5 : 95.5))
    const { container } = render(plot(store, { readings: judged(95.5) }))
    expect(filled(container, 'fill-warn')).toBe(true)
    expect(filled(container, 'fill-crit')).toBe(true)
  })

  it('colours what a column has above its limit, and all of one below a lower limit', () => {
    const heights = (container: HTMLElement, fill: string) => {
      const boxes = container.querySelector(`[data-marks] .${fill}`)!.getAttribute('d')!
      return [...boxes.matchAll(/M\S+ ([\d.]+)H\S+?V([\d.]+)/g)].map(([, top, bottom]) => [
        Number(top),
        Number(bottom),
      ])
    }
    const { store } = utilization(300, () => 80)
    const { container } = render(
      plot(store, { form: 'columns', readings: [reading(80, { limits })] }),
    )
    // 182 px stand for 100. Above, a pixel of ground parts it from the rest.
    const [top, bottom] = heights(container, 'fill-warn')[0]
    expect(top).toBeCloseTo(36.4)
    expect(bottom).toBeCloseTo(53.6)
  })

  it('leaves a mark for a slice that read zero', () => {
    const { container } = render(plot(utilization(100, () => 0).store, { form: 'columns' }))
    const columns = marks(container).querySelector('[class~="fill-(--c)"]')!.getAttribute('d')!
    const [, top, bottom] = columns.match(/^M\S+ ([\d.]+)H\S+V([\d.]+)H/)!
    expect(Number(top)).toBeLessThan(Number(bottom))
  })

  it('has no colour once the connection is lost', () => {
    const { store } = utilization(300, () => 95.5)
    const { container } = render(
      <ConnectionLostContext.Provider value={true}>
        {plot(store, { readings: judged(95.5) })}
      </ConnectionLostContext.Provider>,
    )
    expect(container.querySelector('svg .fill-crit[d*="z"]')).toBeNull()
    expect(filled(container, 'fill-crit')).toBe(false)
    expect(filled(container, 'fill-warn')).toBe(false)
  })

  it('names the limits where there is room, numbers them where there is less', () => {
    const { store } = utilization(300)
    const { rerender } = render(
      plot(store, { readings: judged(50), size: { width: 600, height: 300 } }),
    )
    expect(screen.getByText('70 warning')).toBeTruthy()
    expect(screen.getByText('90 critical')).toBeTruthy()

    rerender(plot(store, { readings: judged(50), size: { width: 280, height: 150 } }))
    expect(screen.getByText('70')).toBeTruthy()

    rerender(plot(store, { readings: judged(50), size: { width: 130, height: 50 } }))
    expect(screen.queryByText('70')).toBeNull()
  })
})

describe('several series', () => {
  const both = (i: number) => {
    const snapshot = snapshotAt(T0 + i * 1000, valueOf(i))
    return { ...snapshot, cpu: { ...snapshot.cpu, aggregate_percent: 25 } }
  }

  it('share a plot and a scale when they are of one unit, each named at its end', () => {
    const { store } = storeOf(100, both)
    const { container } = render(
      plot(store, {
        readings: [
          reading(50, { id: 'gpu', label: 'GPU' }),
          reading(25, { id: 'cpu', label: 'CPU', history: 'cpuAggregate' }),
        ],
      }),
    )
    expect(container.querySelectorAll('[data-marks]')).toHaveLength(1)
    expect(screen.getByText('GPU')).toBeTruthy()
    expect(screen.getByText('CPU')).toBeTruthy()
    expect(screen.getAllByText('100')).toHaveLength(1)
  })

  it('get a row each when their units differ, with their value and own scale', () => {
    const { store } = storeOf(100, both)
    const { container } = render(
      plot(store, {
        readings: [
          reading(50, { id: 'util', label: 'Utilization' }),
          reading(40, { id: 'temp', label: 'Temperature', unit: 'celsius', max: null, history: 'gpuTemp' }),
          reading(0, { id: 'fan', label: 'Fan', history: null, now: { state: 'not-reported' } }),
        ],
        size: { width: 400, height: 260 },
      }),
    )
    expect(container.querySelectorAll('[data-marks]')).toHaveLength(2)
    expect(screen.getByText('Temperature').parentElement!.textContent).toContain('40')
    expect(screen.getByText('Fan').parentElement!.textContent).toMatch(/not reported/i)
  })

  it('keep the plot of one with no reading yet, and the clock under the last', () => {
    const { store } = storeOf(100, both)
    const { container } = render(
      plot(store, {
        readings: [
          reading(50, { id: 'util', label: 'Utilization' }),
          reading(0, { id: 'tps', label: 'Rate', unit: 'ms', max: null, history: 'x:tps', now: { state: 'pending' } }),
        ],
        size: { width: 400, height: 260 },
      }),
    )
    expect(container.querySelectorAll('rect.fill-plot')).toHaveLength(2)
    expect(screen.getByText('Rate').parentElement!.textContent).toMatch(/no reading yet/i)
    const clock = Number(container.querySelector('[data-whole]')!.getAttribute('y'))
    expect(clock).toBeGreaterThan(200)
  })

  it('have no clock where no row has a plot', () => {
    const { store } = storeOf(100, both)
    const silent = (id: string, unit: 'ms' | 'celsius') =>
      reading(0, { id, label: id, unit, max: null, history: null, now: { state: 'not-reported' } })
    const { container } = render(
      plot(store, { readings: [silent('TTFT', 'ms'), silent('TPOT', 'celsius')], size: { width: 288, height: 80 } }),
    )
    expect(screen.getByText('TTFT')).toBeInTheDocument()
    expect(container.querySelector('[data-whole]')).toBeNull()
  })

  it('pile up as parts of a whole', () => {
    const { store } = storeOf(100, (i) => {
      const snapshot = snapshotAt(T0 + i * 1000)
      return {
        ...snapshot,
        disk: { ...snapshot.disk, read_bytes_per_sec: 100, write_bytes_per_sec: 200 },
      }
    })
    const part = (id: string, value: number, history: string) =>
      reading(value, { id, label: id, unit: 'bytes-per-sec', max: null, part: true, history })
    const { container } = render(
      plot(store, {
        form: 'stacked',
        readings: [part('Read', 100, 'diskRead'), part('Write', 200, 'diskWrite')],
        whole: 400,
      }),
    )
    const height = (n: number) => {
      const parts = container.querySelectorAll('[data-marks] [class~="fill-(--part)"]')
      const numbers = parts[n]
        .getAttribute('d')!
        .match(/ (-?[\d.]+)/g)!
        .map(Number)
      return [Math.min(...numbers), Math.max(...numbers)]
    }
    // 182 px stand for 400: the first from the ground up, the second on top.
    expect(height(0)).toEqual([136.5, 182])
    expect(height(1)).toEqual([45.5, 134.5])
  })
})

describe('the reading line', () => {
  function two(live = true) {
    const { store } = utilization(330)
    return render(
      <>
        {plot(store, { label: 'First' }, live)}
        {plot(store, { label: 'Second', readings: [reading(40, { unit: 'celsius', history: 'gpuTemp' })] }, live)}
      </>,
    )
  }
  const handle = (name: string) => screen.getByRole('slider', { name: `Reading line, ${name}` })
  const picture = (name: string) => screen.getByRole('img', { name })

  afterEach(() => {
    for (const slider of screen.queryAllByRole('slider')) fireEvent.pointerLeave(slider)
  })

  it('moves with the arrow keys on every chart, and goes with Escape', () => {
    two()
    act(() => handle('First').focus())
    fireEvent.keyDown(handle('First'), { key: 'ArrowLeft' })

    // The chart that is read says when; the other only says what.
    expect(within(picture('First')).getByText(/^\d\d:\d\d:\d\d$/)).toBeTruthy()
    expect(within(picture('Second')).queryByText(/^\d\d:\d\d:\d\d$/)).toBeNull()
    expect(within(picture('Second')).getByText('40')).toBeTruthy()

    const first = handle('First').getAttribute('aria-valuetext')
    fireEvent.keyDown(handle('First'), { key: 'ArrowLeft' })
    expect(handle('First').getAttribute('aria-valuetext')).not.toBe(first)

    fireEvent.keyDown(handle('First'), { key: 'Escape' })
    expect(picture('Second').querySelectorAll('circle.fill-ink')).toHaveLength(0)
    expect(handle('First').getAttribute('aria-valuetext')).toBe('now')
  })

  it('follows a pointer or a finger, and stands on a reading', () => {
    two()
    // jsdom has no layout, so the plot's box is at 0 and as wide as it is said.
    vi.spyOn(handle('First'), 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 300,
      height: 180,
    } as DOMRect)
    fireEvent.pointerMove(handle('First'), { clientX: 150, clientY: 50 })
    const at = Number(picture('Second').querySelector('g[data-t]:last-of-type')!.getAttribute('data-t'))
    expect((at - T0) % 1000).toBe(0)

    fireEvent.pointerLeave(handle('First'))
    expect(picture('First').querySelectorAll('circle.fill-ink')).toHaveLength(0)
  })

  it('takes the place of the peak’s note', () => {
    const { store } = utilization(330, (i) => (i === 200 ? 90.5 : 40.5))
    render(plot(store, { label: 'First' }))
    expect(screen.getByText(/^Peak 9[01] at/)).toBeTruthy()
    fireEvent.keyDown(handle('First'), { key: 'ArrowLeft' })
    expect(screen.queryByText(/^Peak/)).toBeNull()
  })

  it('outlives the row it was on', () => {
    const { store } = utilization(330)
    const rows = [
      reading(50),
      reading(25, { id: 'cpu', label: 'CPU', unit: 'watts', history: 'cpuAggregate' }),
      reading(40, { id: 'temp', label: 'Temperature', unit: 'celsius', history: 'gpuTemp' }),
    ]
    const { rerender } = render(plot(store, { readings: rows, label: 'First' }))
    vi.spyOn(handle('First'), 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 300,
      height: 180,
    } as DOMRect)
    fireEvent.pointerMove(handle('First'), { clientX: 150, clientY: 170 })
    expect(handle('First').getAttribute('aria-valuetext')).toMatch(/40 °C$/)

    rerender(plot(store, { readings: rows.slice(0, 2), label: 'First' }))
    expect(handle('First').getAttribute('aria-valuetext')).toBe('now')
  })

  it('changes the row with Up and Down, and says whose value it reads', () => {
    const { store } = utilization(330)
    const rows = [
      reading(0, { id: 'none', label: 'Queue', now: { state: 'not-reported' }, history: null }),
      reading(25, { id: 'cpu', label: 'CPU', unit: 'watts', history: 'cpuAggregate' }),
      reading(40, { id: 'temp', label: 'Temperature', unit: 'celsius', history: 'gpuTemp' }),
    ]
    render(plot(store, { readings: rows, label: 'First' }))
    const says = () => handle('First').getAttribute('aria-valuetext')
    const press = (key: string) => fireEvent.keyDown(handle('First'), { key })
    const clock = /\d\d:\d\d:\d\d/

    // Of the first row that has readings.
    press('ArrowLeft')
    expect(says()).toMatch(/^CPU \S+ 25 W$/)
    const time = clock.exec(says()!)![0]

    press('ArrowDown')
    expect(says()).toBe(`Temperature ${time} 40 °C`)
    press('ArrowDown')
    expect(says()).toMatch(/^Temperature/)
    press('ArrowLeft')
    expect(says()).toMatch(/^Temperature/)
    expect(clock.exec(says()!)![0]).not.toBe(time)

    press('ArrowUp')
    press('ArrowUp')
    expect(says()).toMatch(/^CPU/)
    expect(handle('First')).toHaveAccessibleDescription('Up and Down change the series')
  })

  it('leaves Up and Down to the page where there is one row', () => {
    two()
    expect(fireEvent.keyDown(handle('First'), { key: 'ArrowDown' })).toBe(true)
    expect(handle('First')).toHaveAttribute('aria-valuetext', 'now')
  })

  it('is not there to grab while the page is edited', () => {
    two(false)
    expect(screen.queryAllByRole('slider')).toHaveLength(0)
  })

  it('names the busiest row of a heatmap', () => {
    const { store } = storeOf(60, (i) => {
      const snapshot = snapshotAt(T0 + i * 1000)
      return {
        ...snapshot,
        cpu: {
          ...snapshot.cpu,
          per_core: [
            { id: 0, usage_percent: 12 },
            { id: 1, usage_percent: 88 },
          ],
        },
      }
    })
    const cores = [0, 1].map((id) =>
      reading(0, { id: `core:${id}`, label: `Core ${id}`, history: `cpuCore:${id}` }),
    )
    render(plot(store, { form: 'heatmap', readings: cores, label: 'Cores' }))
    fireEvent.keyDown(handle('Cores'), { key: 'ArrowLeft' })
    expect(handle('Cores').getAttribute('aria-valuetext')).toMatch(/Core 1 88 %$/)
  })
})

describe('a trend’s words', () => {
  it('names the chart for a screen reader, with nothing drawn before it is measured', () => {
    const { store } = utilization(60)
    const { container, rerender } = render(plot(store, { size: { width: 0, height: 0 } }))
    expect(screen.getByRole('img', { name: 'GPU utilization, last 5 minutes' })).toBeTruthy()
    expect(container.querySelector('svg')).toBeNull()

    rerender(plot(store))
    expect(screen.getByRole('img', { name: 'GPU utilization, last 5 minutes' }).tagName).toBe('svg')
  })

  it('sheds the clock and then the numbers as the box gets smaller', () => {
    const { store } = utilization(330)
    const clock = () => screen.queryAllByText(/^\d\d:\d\d$/).length
    const { rerender } = render(plot(store))
    expect(clock()).toBeGreaterThan(0)

    rerender(plot(store, { size: { width: 300, height: 70 } }))
    expect(clock()).toBe(0)
    expect(screen.getByText('100')).toBeTruthy()

    rerender(plot(store, { size: { width: 130, height: 50 } }))
    expect(screen.queryByText('100')).toBeNull()
  })
})
