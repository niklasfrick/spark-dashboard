/** What everything shares that moves with the frames of the screen. */

import { createContext } from 'react'

/** Whose values are drawn. Marks do not glide from those of one engine to those
 *  of another: there was nothing between them. */
export const DrawnSource = createContext('')

/** Where the time axis ends at a frame, and whether it goes on from there.
 *  Outside of a time chart, after all there is. */
export interface AxisEnd {
  at: (now: number) => number
  runs: boolean
}
export const AxisEndContext = createContext<AxisEnd>({ at: () => Infinity, runs: false })

/** The time of the frame on screen, which is what was last moved to. What is
 *  drawn between two frames joins what moves there. */
export const frameTime = () => Number(document.timeline?.currentTime ?? performance.now())

/** Of a screen pixel. Finer than the eye tells a mark's motion apart, and at a
 *  long window coarse enough that most frames leave the picture as it is. */
const STEPS_PER_PIXEL = 8

export function snap(x: number): number {
  const ratio = (globalThis.devicePixelRatio || 1) * STEPS_PER_PIXEL
  return Math.round(x * ratio) / ratio
}

/** Between two steps of what moves slowly. */
const BEAT_MS = 40

/**
 * Calls `move` with the time of each frame something this fast has a step in,
 * until it is told to stop.
 *
 * The charts of a page scroll at speeds of their own, and most of them take
 * longer to a step than a frame. Were each moved when its own is due, one of them
 * would have the page painted in every frame. So the slow ones share theirs, and
 * between those no frame is asked for.
 */
export function everyStep(pxPerMs: () => number, move: (now: number) => void): () => void {
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const ask = () => {
    frame = requestAnimationFrame((now) => {
      move(now)
      if (pxPerMs() * BEAT_MS * STEPS_PER_PIXEL > 1) ask()
      else timer = setTimeout(ask, BEAT_MS - (now % BEAT_MS))
    })
  }
  ask()
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
}

/** Writing an attribute has the browser style and paint the chart again, even
 *  when it says what it said before. */
export function set(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value)
}
