/**
 * A real finger, and a real mouse, for the specs that run in a real browser.
 *
 * The touches go in through the browser's own input, below the page: it decides
 * whether a swipe scrolls, and sends the page the touch and the pointer events
 * that follow. Events a spec dispatched itself would skip that decision, which is
 * the half of a touch drag that breaks.
 */

// For the type of `cdp()`, which the browser provider declares.
import type {} from '@vitest/browser-playwright'
import { cdp } from 'vitest/browser'

interface Point {
  x: number
  y: number
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

type Touch = 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel'

async function send(type: Touch, points: readonly Point[]): Promise<void> {
  // The spec runs in a frame of the page the touches go to.
  const frame = window.frameElement?.getBoundingClientRect()
  await cdp().send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map(({ x, y }, id) => ({
      x: x + (frame?.left ?? 0),
      y: y + (frame?.top ?? 0),
      id,
    })),
  })
}

export const finger = {
  down: (at: Point) => send('touchStart', [at]),
  /** A second one, while the first stays where it is. */
  second: (first: Point, at: Point) => send('touchStart', [first, at]),
  /** In steps of a frame, as a hand moves. */
  async move(from: Point, to: Point, steps = 10): Promise<void> {
    for (let step = 1; step <= steps; step++) {
      const at = (a: number, b: number) => a + ((b - a) * step) / steps
      await send('touchMove', [{ x: at(from.x, to.x), y: at(from.y, to.y) }])
      await pause(16)
    }
  },
  up: () => send('touchEnd', []),
  async tap(at: Point): Promise<void> {
    await send('touchStart', [at])
    await send('touchEnd', [])
  },
  /** The system takes the touch, as for a call that comes in. */
  taken: () => send('touchCancel', []),
  /** Longer than a drag waits for. */
  rest: () => pause(400),
}

/** A mouse button held down from one point to another, for a narrow window on a
 *  desktop. */
export async function dragMouse(from: Point, to: Point): Promise<void> {
  const frame = window.frameElement?.getBoundingClientRect()
  const mouse = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', { x, y }: Point) =>
    cdp().send('Input.dispatchMouseEvent', {
      type,
      x: x + (frame?.left ?? 0),
      y: y + (frame?.top ?? 0),
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
    })
  await mouse('mousePressed', from)
  await mouse('mouseMoved', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 })
  await mouse('mouseMoved', to)
  await mouse('mouseReleased', to)
}
