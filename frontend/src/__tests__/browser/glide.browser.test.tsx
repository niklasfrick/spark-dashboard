import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AxisEndContext, DrawnSource, type AxisEnd } from '@/components/charts/frame'
import { Glide } from '@/components/charts/Glide'
import { valueAt, type Track } from '@/components/charts/track'

// How one mark moves. The browser does it, so its animation is asked where the
// mark is at a time, and no test waits for one.

afterEach(() => vi.unstubAllGlobals())

const mark = (to: number, key = 'mark') => (
  <svg>
    <Glide key={key} to={[to]} place={(at) => `translate(0px,${at}px)`} />
  </svg>
)
const group = (container: HTMLElement) => container.querySelector('g')!
const place = (container: HTMLElement) => group(container).getCTM()!.f - container.querySelector('svg')!.getCTM()!.f
const wayOf = (container: HTMLElement) => group(container).getAnimations()[0]
/** Where it is so long after it left. */
function after(container: HTMLElement, ms: number) {
  const way = wayOf(container)
  way.pause()
  way.currentTime = ms
  return place(container)
}
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

describe('a mark that stands at a value', () => {
  it('is there from the start, and goes evenly to a new value', () => {
    const { container, rerender } = render(mark(100))
    expect(place(container)).toBe(100)
    expect(wayOf(container)).toBeUndefined()

    rerender(mark(200))
    for (const share of [0, 0.25, 0.5, 0.75]) {
      expect(after(container, 500 * share)).toBeCloseTo(100 + 100 * share, 1)
    }
    wayOf(container).finish()
    expect(place(container)).toBe(200)
  })

  it('turns round from where it is, without a jump', async () => {
    const { container, rerender } = render(mark(0))
    rerender(mark(1000))
    await wait(150)
    const [at, before] = [performance.now(), place(container)]
    rerender(mark(0))
    const turned = after(container, 0)
    expect(turned).toBeGreaterThan(200)
    // Two pixels each millisecond, and a frame between what is asked for and
    // what was seen.
    expect(Math.abs(turned - before)).toBeLessThan((performance.now() - at + 40) * 2)
    expect(after(container, 250)).toBeCloseTo(turned / 2, 0)
  })

  it('stays on its way through renders that change nothing', async () => {
    const { container, rerender } = render(mark(0))
    rerender(mark(100))
    const until = performance.now() + 500
    await wait(100)
    rerender(mark(100))
    const left = Number(wayOf(container).effect!.getComputedTiming().endTime)
    expect(Math.abs(performance.now() + left - until)).toBeLessThan(60)
  })

  it('is somewhere else at once under another key', () => {
    const { container, rerender } = render(mark(100))
    rerender(mark(200, 'resized'))
    expect(place(container)).toBe(200)
  })

  it('is at the value of another engine at once', () => {
    const of = (engine: string, value: number) => <DrawnSource value={engine}>{mark(value)}</DrawnSource>
    const { container, rerender } = render(of('one', 100))
    rerender(of('two', 200))
    expect(place(container)).toBe(200)
    rerender(of('two', 100))
    expect(after(container, 0)).toBe(200)
  })

  it('goes there at once for an operator who asked for less motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    const { container, rerender } = render(mark(100))
    rerender(mark(200))
    expect(place(container)).toBe(200)
  })
})

describe('a mark at the end of a line', () => {
  /** An axis that ends at zero now, and runs a little slow. */
  const running = (): AxisEnd => {
    const now = performance.now()
    return { at: (time) => (time - now) * 0.95, runs: true }
  }
  const at = (track: Track, axis: AxisEnd) => (
    <AxisEndContext value={axis}>
      <svg>
        <Glide along={[track]} place={(value) => `translate(0px,${value}px)`} />
      </svg>
    </AxisEndContext>
  )
  const line = (...values: number[]) => values.map((value, i) => ({ t: (i - 1) * 1000, value }))

  it('is on the line in every frame, round its corners too, and stops where it ends', () => {
    const track = line(10, 30, 80, 20)
    const { container } = render(at(track, running()))
    for (const ms of [0, 300, 900, 1050, 1500, 2000]) {
      expect(after(container, ms)).toBeCloseTo(valueAt(track, ms * 0.95), 0)
    }
    wayOf(container).finish()
    expect(place(container)).toBeCloseTo(20)
  })

  it('makes up evenly for a line that came late', () => {
    // The axis ran on past the last reading, so the line begins halfway up.
    const { container, rerender } = render(at(line(10, 10).map((p) => ({ ...p, t: p.t - 500 })), running()))
    const track = [{ t: -500, value: 10 }, { t: 500, value: 90 }]
    rerender(at(track, running()))
    const way = [0, 100, 200, 300, 400, 500].map((ms) => after(container, ms))
    expect(way[0]).toBeCloseTo(10, 0)
    way.slice(1).forEach((place, i) => {
      expect(place - way[i]).toBeGreaterThan(5)
      expect(place - way[i]).toBeLessThan(25)
    })
    expect(Math.max(...way)).toBeLessThanOrEqual(90)
  })

  it('neither jumps nor shoots over the peak that makes its scale grow', () => {
    // From a third of the plot to nothing on the new scale, and up to its peak.
    const { container, rerender } = render(at(line(33, 33), running()))
    rerender(at(line(1, 1, 83), running()))
    const way = Array.from({ length: 20 }, (_, i) => after(container, i * 50))
    way.slice(1).forEach((place, i) => expect(Math.abs(place - way[i])).toBeLessThan(8))
    expect(way[0]).toBeCloseTo(33, 0)
    expect(Math.max(...way)).toBeLessThanOrEqual(83)
  })

  it('has no way to go while the page is edited', () => {
    const { container } = render(at(line(10, 30, 80), { at: () => 400, runs: false }))
    expect(place(container)).toBeCloseTo(50, 0)
    expect(wayOf(container)).toBeUndefined()
  })
})
