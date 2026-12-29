import '@/index.css'
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cdp } from 'vitest/browser'
import { ExpertMap } from '@/components/grid/panels/ExpertMap'
import { LiveMotionContext } from '@/hooks/useLiveMotion'
import type { ExpertActivity } from '@/types/metrics'

// The map is a canvas, so whether it is lit, sharp and still is only to be seen
// in its pixels.

const CELLS = 576
const BUSY_CELL = 100

function sums(busiest: number): ExpertActivity {
  const routed = Array(CELLS).fill(0)
  routed[BUSY_CELL] = busiest
  return { total: 10_240, cells: 'Summed', routed, recent: Array(CELLS).fill(0) }
}

function Map({ busiest, live = true, width = 330 }: { busiest: number; live?: boolean; width?: number }) {
  return (
    <LiveMotionContext.Provider value={live}>
      <div style={{ width, height: 200 }}>
        <ExpertMap activity={sums(busiest)} color="#8b5cf6" label="Experts" />
      </div>
    </LiveMotionContext.Provider>
  )
}

const canvas = () => screen.getByRole<HTMLCanvasElement>('img', { name: 'Experts' })
const picture = () => canvas().toDataURL()
const wait = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)))

/** How many different colors the map has. The edges of a cell add some of their
 *  own, so an idle one has a few. */
function colors(): number {
  const { width, height } = canvas()
  const { data } = canvas().getContext('2d')!.getImageData(0, 0, width, height)
  return new Set(new Uint32Array(data.buffer)).size
}

/** How many frames are asked for in that time. */
async function framesIn(ms: number): Promise<number> {
  const asked = vi.spyOn(window, 'requestAnimationFrame')
  await wait(ms)
  const frames = asked.mock.calls.length
  asked.mockRestore()
  return frames
}

const motion = (value: string) =>
  cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
afterEach(() => motion('no-preference'))

describe('the map of the experts', () => {
  it('is drawn when idle, holds still, and lights up with use', async () => {
    const view = render(<Map busiest={0} />)
    await wait(100)
    const idle = picture()
    expect(colors()).toBeGreaterThan(1)
    await wait(150)
    expect(picture()).toBe(idle)

    view.rerender(<Map busiest={40} />)
    await wait(400)
    expect(picture()).not.toBe(idle)
  })

  it('cools down slowly, and asks the browser for no more frames after', async () => {
    const view = render(<Map busiest={0} />)
    await wait(100)
    const idle = picture()
    // Lukewarm, which cools in a third of the time that a hot cell takes.
    view.rerender(<Map busiest={0.1} />)
    await wait(600)
    expect(await framesIn(200)).toBeGreaterThan(0)
    view.rerender(<Map busiest={0} />)
    await wait(300)
    expect(picture()).not.toBe(idle)

    await wait(4000)
    expect(picture()).toBe(idle)
    expect(await framesIn(200)).toBe(0)
  }, 10_000)

  it('has a pixel for each of the screen’s, also in another size', async () => {
    const view = render(<Map busiest={0} />)
    await wait(100)
    for (const width of [330, 480]) {
      view.rerender(<Map busiest={0} width={width} />)
      await wait(100)
      const box = canvas().getBoundingClientRect()
      expect(box.width).toBe(width)
      expect(canvas().width).toBe(Math.round(width * window.devicePixelRatio))
      expect(canvas().height).toBe(Math.round(200 * window.devicePixelRatio))
    }
  })

  it('holds still while the page is edited, and is drawn again in another size', async () => {
    const view = render(<Map busiest={40} />)
    await wait(300)
    view.rerender(<Map busiest={40} live={false} />)
    await wait(100)
    const held = picture()
    expect(await framesIn(400)).toBe(0)
    expect(picture()).toBe(held)

    view.rerender(<Map busiest={40} live={false} width={480} />)
    await wait(100)
    expect(colors()).toBeGreaterThan(1)
  })

  it('shows a busy cell at once and without a spark where less motion is asked for', async () => {
    await motion('reduce')
    const view = render(<Map busiest={0} />)
    await wait(100)
    const idle = picture()
    view.rerender(<Map busiest={40} />)
    const lit = picture()
    expect(lit).not.toBe(idle)
    await wait(400)
    expect(picture()).toBe(lit)
  })
})
