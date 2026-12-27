/// <reference types="@vitest/browser-playwright" />
// For the type of `cdp()`, which the browser provider declares.
import '@/index.css'
import { useSyncExternalStore, type ReactNode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cdp } from 'vitest/browser'
import { TrendPlot } from '@/components/charts/TrendPlot'
import { CellsForm } from '@/components/grid/forms/CellsForm'
import { GaugeForm } from '@/components/grid/forms/GaugeForm'
import { LevelForm } from '@/components/grid/forms/LevelForm'
import { MetricsStoreContext } from '@/hooks/useMetricsStore'
import type { TrendForm } from '@/lib/dashboard/forms'
import { excursions } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { MetricsHistoryStore } from '@/lib/metricsHistoryStore'
import { makeReading } from '@/test/readings'
import { snapshotAt } from '@/test/snapshot'

// How marks get from one place to the next, frame by frame, while samples land.
// A step is judged against the time its frame took, so a slow machine that drops
// frames takes larger steps and is allowed them.

const T0 = 1_700_000_000_000
/** Longer than a scale takes to change, so what stands still for a part of it is
 *  seen to. */
const EVERY_MS = 1000
/** Seven minutes, so the window of five is full and the axis scrolls. */
const HISTORY = 420
const WINDOW_MS = 300_000
/** The shortest time any mark takes to a new place. */
const GLIDE_MS = 500
const LIMITS = { warning: 80, critical: 95 }

/** A sample. Never a whole number, or its rounding would be undone. Two are high
 *  and two are low: a point of a line is the mean of two. */
function sampleOf(i: number, { peak = 10, percent }: { peak?: number; percent?: number } = {}) {
  const high = i % 4 < 2
  const base = snapshotAt(T0 + i * EVERY_MS, percent ?? (high ? 70.5 : 30.5))
  return {
    ...base,
    cpu: {
      ...base.cpu,
      per_core: Array.from({ length: 8 }, (_, id) => ({ id, usage_percent: percent ?? (i * 7 + id * 23) % 100 })),
    },
    memory: { ...base.memory, used_bytes: percent ?? (high ? 60 : 40), gpu_estimated_bytes: high ? 20 : 15, cached_bytes: high ? 20 : 30 },
    disk: { ...base.disk, read_bytes_per_sec: peak, write_bytes_per_sec: high ? 5 : 9 },
    network: { ...base.network, rx_bytes_per_sec: percent ?? (high ? 30 : 8), tx_bytes_per_sec: high ? 8 : 30 },
  }
}

const rate = { unit: 'tokens-per-sec', max: null } as const
const bytes = { unit: 'bytes', max: 128 } as const
/** Each form with what moves in it: values, the end of a scale, limits. */
const TRENDS: Record<string, { form: TrendForm; readings: Partial<SeriesReading>[] }> = {
  line: { form: 'line', readings: [{ limits: LIMITS }] },
  area: { form: 'area', readings: [{ ...rate, history: 'diskRead' }] },
  columns: { form: 'columns', readings: [{ ...rate, history: 'diskRead', limits: { warning: 9, critical: 12 } }] },
  overlay: {
    form: 'line',
    readings: [
      { ...rate, id: 'rx', label: 'RX', history: 'networkRx' },
      { ...rate, id: 'tx', label: 'TX', history: 'networkTx' },
    ],
  },
  rows: {
    form: 'line',
    readings: [{ limits: LIMITS }, { ...rate, id: 'read', label: 'Read', history: 'diskRead' }],
  },
  stacked: {
    form: 'stacked',
    readings: [
      { ...bytes, id: 'used', label: 'Used', history: 'memoryUsed', headline: true },
      { ...bytes, id: 'gpu', label: 'GPU', history: 'memoryGpu', part: true },
      { ...bytes, id: 'cache', label: 'Cache', history: 'memoryCached', part: true },
    ],
  },
  heatmap: {
    form: 'heatmap',
    readings: Array.from({ length: 8 }, (_, id) => ({ id: `core:${id}`, label: `Core ${id}`, history: `cpuCore:${id}` })),
  },
}
const VALUES = { gauge: GaugeForm, level: LevelForm, cells: CellsForm }
const SIZE = { width: 400, height: 200 }

function Panel({ name, store, children }: { name: string; store: MetricsHistoryStore; children: (now: (reading: Partial<SeriesReading>) => SeriesReading) => ReactNode }) {
  useSyncExternalStore(
    (listener) => store.subscribeAll(listener),
    () => store.ingestVersion(),
  )
  const now = (over: Partial<SeriesReading>) => {
    const reading = makeReading(over)
    const value = store.getChartData(reading.history!, '5m').at(-1)!.value
    return { ...reading, now: { state: 'value' as const, value } }
  }
  return (
    <div data-form={name} style={SIZE}>
      {children(now)}
    </div>
  )
}

function mount() {
  const store = new MetricsHistoryStore()
  const now = performance.now()
  for (let i = 0; i < HISTORY; i++) store.ingest(sampleOf(i), now - (HISTORY - 1 - i) * EVERY_MS)
  let next = HISTORY
  render(
    <MetricsStoreContext.Provider value={store}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, padding: 20 }}>
        {Object.entries(TRENDS).map(([name, { form, readings }]) => (
          <Panel key={name} name={name} store={store}>
            {(at) => <TrendPlot form={form} readings={readings.map(at)} window="5m" size={SIZE} whole={128} label={name} />}
          </Panel>
        ))}
        {Object.entries(VALUES).map(([name, Form]) => (
          <Panel key={name} name={name} store={store}>
            {(at) => {
              const reading = at(name === 'cells' ? { history: 'cpuCore:0' } : { limits: LIMITS })
              // Without a history, its state is that of the value.
              const outside = excursions([{ ...reading, history: null }], () => [])
              return <Form readings={[reading]} size={SIZE} panel={SIZE} window="5m" outside={outside} />
            }}
          </Panel>
        ))}
      </div>
    </MetricsStoreContext.Provider>,
  )
  return { land: (values?: Parameters<typeof sampleOf>[1]) => act(() => store.ingest(sampleOf(next++, values))) }
}

type Place = Record<string, number>
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
const panel = (name: string) => document.querySelector<HTMLElement>(`[data-form="${name}"]`)!
const all = (root: Element, what: string) => [...root.querySelectorAll<SVGGraphicsElement>(what)]

/** The height of a drawn line at a time on the page's clock, or null where it is
 *  not in view. */
function heightAt(line: SVGGraphicsElement, seconds: number, right: number): number | null {
  const { a, d, e, f } = line.getScreenCTM()!
  if (a * seconds + e > right) return null
  const points = line.getAttribute('d')!.split('M').at(-1)!.split('L')
  let after: number[] | undefined
  for (let i = points.length - 1; i >= 0; i--) {
    const at = points[i].split(' ').map(Number)
    if (at[0] <= seconds) {
      if (!after) return null
      const share = (seconds - at[0]) / (after[0] - at[0])
      return (at[1] + (after[1] - at[1]) * share) * d + f
    }
    after = at
  }
  return null
}

/** The right side of the plot a mark is drawn on. */
function rightOf(mark: SVGGraphicsElement): number {
  const box = mark.closest('[clip-path]')!.getAttribute('clip-path')!.slice(5, -1)
  const plot = document.getElementById(box)!.querySelector('rect')!
  return mark.ownerSVGElement!.getBoundingClientRect().left + plot.x.baseVal.value + plot.width.baseVal.value
}

/** How far a height is from where a line gets to the right side of its plot. The
 *  line moves on by an eighth of a pixel at a time, so it is taken at any height
 *  it has that close to it. Null where it does not reach the side. */
function offEnd(line: SVGGraphicsElement, y: number): number | null {
  const { a, e } = line.getScreenCTM()!
  const right = rightOf(line)
  const heights = Array.from({ length: 21 }, (_, i) => heightAt(line, (right + (i - 10) * 0.03 - e) / a, Infinity))
  if (heights.includes(null)) return null
  const [low, high] = [Math.min(...(heights as number[])), Math.max(...(heights as number[]))]
  return Math.max(0, low - y, y - high)
}

/** Where every part of a form is that a value, a scale or the time moves. Each
 *  part keeps its name for as long as it is the same mark. */
function placesIn(root: HTMLElement): Place {
  const at: Place = {}
  const middle = (mark: Element) => {
    const { left, top, width, height } = mark.getBoundingClientRect()
    return { x: left + width / 2, y: top + height / 2 }
  }
  all(root, '[data-marks]').forEach((marks, n) => {
    const { a, e } = marks.getScreenCTM()!
    // A line is only settled there by the time its next sample is due. One that
    // comes late may still change the last of it.
    const right = rightOf(marks) - 1
    // A time that is in view all along.
    const seconds = Math.round(((T0 % 3_600_000) + HISTORY * EVERY_MS) / 1000) - 60
    at[`marks ${n} x`] = a * seconds + e
    for (const [i, line] of all(marks, '[stroke-linejoin="round"][fill="none"]').entries()) {
      for (let s = seconds + 48; s < seconds + 66; s += 0.5) {
        const height = heightAt(line, s, right)
        if (height !== null) at[`line ${n} ${i} at ${s} y`] = height
      }
    }
  })
  for (const mark of all(root, 'text[data-t], path[data-t], [data-drift] circle, g[data-t] > g > path')) {
    const { x } = middle(mark)
    const time = mark.closest<SVGElement>('[data-t]')!.dataset.t
    if (x > 0) at[`${mark.tagName} ${time} x`] = x
  }
  for (const mark of all(root, '[data-open]')) {
    const { left, top, width } = mark.getBoundingClientRect()
    if (width > 0) Object.assign(at, { [`open ${mark.dataset.open} x`]: left, [`open ${mark.dataset.open} y`]: top })
  }
  const heights = {
    pointer: 'path[d$="l10 -6v12z"]',
    name: 'text.font-bold',
    limit: 'path[stroke-dasharray="6 4"]',
    band: 'rect.fill-band',
  }
  for (const [name, what] of Object.entries(heights)) {
    all(root, what).forEach((mark, i) => (at[`${name} ${i} ${mark.textContent} y`] = mark.getBoundingClientRect().top))
  }
  for (const text of all(root, 'text:not([data-t])')) {
    if (/^(9|12)( |$)/.test(text.textContent)) at[`number ${text.textContent} y`] = middle(text).y
  }
  // How far a pointer, or the start of a name's leader, is from the end of its line.
  const ends = [...all(root, 'path[d$="l10 -6v12z"]'), ...all(root, 'path[d="M0 0h7"]')]
  const lines = all(root, '[data-marks]').flatMap((marks) => all(marks, '[stroke-linejoin="round"][fill="none"]').slice().reverse())
  // Columns have no line.
  lines.forEach((line, i) => {
    const off = offEnd(line, ends[i].getScreenCTM()!.f)
    if (off !== null) at[`end ${i} off`] = off
  })
  // The fill of a gauge and of a level, and their pointers. That of a gauge is
  // turned: by an arc of a hundred pixels.
  for (const mark of all(root, 'g[clip-path] > g:last-of-type:not([data-marks])')) {
    const { b, e } = mark.getScreenCTM()!
    at['fill x'] = b === 0 ? e : Math.asin(b) * 100
  }
  for (const mark of all(root, 'path[d^="M0 0L"]')) at['pointer x'] = middle(mark).x
  return at
}

interface Frame {
  t: number
  at: Record<string, Place>
}

/** Looks at every form in every frame for as long as `during` runs. */
async function watch(during: () => Promise<void>): Promise<Frame[]> {
  const frames: Frame[] = []
  const names = [...Object.keys(TRENDS), ...Object.keys(VALUES)]
  let on = true
  requestAnimationFrame(function look(t) {
    if (!on) return
    frames.push({ t, at: Object.fromEntries(names.map((name) => [name, placesIn(panel(name))])) })
    requestAnimationFrame(look)
  })
  await during()
  on = false
  return frames
}

const wayOf = (frames: Frame[], form: string, part: string) => {
  const there = frames.flatMap(({ at }) => at[form][part] ?? [])
  return Math.max(...there) - Math.min(...there)
}

/** The parts of a form that took a step no even motion takes: more than its
 *  share of the way for the time since the frame before. */
function jumps(frames: Frame[], form: string): string[] {
  const parts = [...new Set(frames.flatMap(({ at }) => Object.keys(at[form])))].filter((part) => !part.endsWith('off'))
  // One point of a line can come into view when its scale is halfway already.
  const kin = (part: string) => parts.filter((other) => other.split(' at ')[0] === part.split(' at ')[0])
  return parts.flatMap((part) => {
    const seen = frames.map(({ at }) => at[form][part])
    const way = Math.max(...kin(part).map((other) => wayOf(frames, form, other)))
    const worst = Math.max(
      0,
      ...seen.map((place, i) => {
        if (i < 2 || place === undefined || seen[i - 1] === undefined) return 0
        // The mark may have moved before or after it was looked at.
        const took = Math.max(frames[i].t - frames[i - 1].t, frames[i - 1].t - frames[i - 2].t)
        return Math.abs(place - seen[i - 1]) - (way * took * 1.25) / GLIDE_MS
      }),
    )
    return worst > 0.4 ? [`${part}: ${worst.toFixed(1)} px too far at once, of ${way.toFixed(1)} px`] : []
  })
}

describe('charts while samples land', () => {
  let frames: Frame[]
  /** How wide the time of each form is. */
  let widths: Record<string, number>

  beforeAll(async () => {
    const { land } = mount()
    act(() => screen.getByRole('slider', { name: 'Reading line, line' }).focus())
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Reading line, line' }), { key: 'ArrowLeft' })
    widths = Object.fromEntries(
      Object.keys(TRENDS).map((name) => [
        name,
        panel(name).querySelector<SVGRectElement>('clipPath rect')!.width.baseVal.value,
      ]),
    )
    // On the backend's clock, whatever a slow page takes to draw one.
    const from = performance.now()
    const samples = (count: number) => wait(from + count * EVERY_MS - performance.now())
    // The first samples settle where the page's clock is.
    await samples(1)
    land()
    frames = await watch(async () => {
      await samples(2)
      land()
      await samples(3)
      land()
      // One that comes late, and the next on time.
      await samples(4.3)
      land()
      await samples(5)
      land()
      // The highest there was by far: the scales that end at the peak grow.
      await samples(6)
      land({ peak: 50 })
      await samples(7)
      land({ peak: 50 })
      // Two at once.
      await samples(9)
      land({ peak: 50 })
      land({ peak: 50 })
      await samples(10)
    })
  }, 30_000)

  it.each([...Object.keys(TRENDS), 'gauge', 'level'])('%s: nothing in it jumps', (form) => {
    expect(jumps(frames, form)).toEqual([])
  })

  it('scrolls every time axis with the clock', () => {
    const seconds = (frames.at(-1)!.t - frames[0].t) / 1000
    for (const name of Object.keys(TRENDS)) {
      const speed = (widths[name] / WINDOW_MS) * 1000
      const way = wayOf(frames, name, 'marks 0 x')
      expect(way, name).toBeGreaterThan(speed * seconds * 0.85 - 0.3)
      expect(way, name).toBeLessThan(speed * seconds * 1.15 + 0.3)
    }
  })

  it('goes all the way to a value, and never past it', () => {
    // From 30.5 to 70.5 of a scale 400 px long.
    expect(wayOf(frames, 'level', 'pointer x')).toBeGreaterThan(159)
    expect(wayOf(frames, 'level', 'pointer x')).toBeLessThan(160.5)
    // The scale went from 15 to 60, and its limit with it.
    expect(wayOf(frames, 'columns', 'limit 0  y')).toBeGreaterThan(50)
    expect(wayOf(frames, 'line', 'pointer 0  y')).toBeGreaterThan(60)
  })
})

/** The longest that a mark stood still, in ms. A mark that turns round is slow
 *  for a moment, and one that a slow page did not look at has moved since. */
function longestRest(frames: Frame[], form: string, part: string): number {
  const seen = frames.flatMap(({ t, at }) => (at[form][part] === undefined ? [] : { t, place: at[form][part] }))
  const way = wayOf(frames, form, part)
  let longest = 0
  let from = seen[0]
  for (const now of seen) {
    if (Math.abs(now.place - from.place) > way / 100) from = now
    longest = Math.max(longest, now.t - from.t)
  }
  return longest
}

/** The marks that follow a value, and the lines they stand at the end of. */
const FOLLOWERS: Record<string, string[]> = {
  line: ['pointer 0  y'],
  area: ['pointer 0  y'],
  columns: ['pointer 0  y'],
  overlay: ['name 0 RX y'],
  rows: ['pointer 0  y'],
  stacked: ['pointer 0  y'],
  gauge: ['pointer x', 'fill x'],
  level: ['pointer x', 'fill x'],
}

describe('a value that changes with every sample', () => {
  let frames: Frame[]
  /** How late the latest sample landed. */
  let late = 0

  beforeAll(async () => {
    const { land } = mount()
    const from = performance.now()
    let landed = 0
    const next = async (values: Parameters<typeof land>[0]) => {
      const due = from + ++landed * EVERY_MS
      await wait(due - performance.now())
      land(values)
      late = Math.max(late, performance.now() - due)
    }
    // Not one like the one before it, nor two like the two before them.
    const values = [25.5, 45.5, 75.5, 60.5]
    const run = async (count: number) => {
      for (let i = 0; i < count; i++) await next({ percent: values[i % 4], peak: values[i % 4] })
    }
    // Until the end of every line has got to the first of them.
    await run(4)
    late = 0
    frames = await watch(() => run(5))
  }, 30_000)

  it.each(Object.keys(FOLLOWERS))('%s: what follows it never rests', (form) => {
    for (const part of FOLLOWERS[form]) {
      expect(wayOf(frames, form, part), part).toBeGreaterThan(5)
      expect(longestRest(frames, form, part), part).toBeLessThan(200 + late)
    }
  })

  it.each([['line', 1], ['area', 1], ['overlay', 2], ['rows', 2], ['stacked', 1]])(
    '%s: a pointer or a name stays on the end of its line',
    (form, lines) => {
      for (let i = 0; i < lines; i++) {
        const off = frames.flatMap(({ at }) => at[form][`end ${i} off`] ?? [])
        expect(off.length).toBeGreaterThan(frames.length / 2)
        expect(Math.max(...off)).toBeLessThan(1)
      }
    },
  )
})

describe('a value beyond a limit', () => {
  it('shows its state at once, and gets there after', async () => {
    const { land } = mount()
    await wait(100)
    const tip = () => placesIn(panel('gauge'))['pointer x']
    const before = tip()
    land({ percent: 97.5 })
    expect(panel('gauge').querySelector('.fill-crit')).not.toBeNull()
    expect(panel('gauge').querySelector('b')).toHaveTextContent('98')
    expect(Math.abs(tip() - before)).toBeLessThan(1)
    await expect.poll(() => Math.abs(tip() - before)).toBeGreaterThan(40)
  })
})

describe('the color of a cell', () => {
  it('fades to the next step', async () => {
    const { land } = mount()
    const cell = panel('cells').querySelector('li')!
    land({ percent: 5 })
    await wait(400)
    const from = getComputedStyle(cell).backgroundColor
    land({ percent: 95 })
    expect(getComputedStyle(cell).backgroundColor).toBe(from)
    await expect.poll(() => getComputedStyle(cell).backgroundColor).not.toBe(from)
  })
})

describe('an operator who asked for less motion', () => {
  const ask = (value: string) =>
    cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
  beforeAll(() => ask('reduce'))
  afterAll(() => ask(''))

  it('sees each mark in its new place with the sample', async () => {
    const { land } = mount()
    await wait(100)
    land()
    const forms = ['line', 'overlay', 'columns', 'gauge', 'level']
    const after = forms.map((name) => placesIn(panel(name)))
    await wait(GLIDE_MS / 2)
    expect(forms.map((name) => placesIn(panel(name)))).toEqual(after)
  })
})
