import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { everyStep } from './frame'

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'performance'],
  })
})
afterEach(() => vi.useRealTimers())

/** The frames of a second in which something this fast is moved. */
function framesOf(pxPerSecond: number, startedAfter = 0): { frames: Set<number>; stop: () => void } {
  vi.advanceTimersByTime(startedAfter)
  const frames = new Set<number>()
  return { frames, stop: everyStep(() => pxPerSecond / 1000, (now) => frames.add(now)) }
}

describe('what scrolls', () => {
  it('is moved in every frame when it is fast', () => {
    const { frames } = framesOf(20)
    vi.advanceTimersByTime(1000)
    expect(frames.size).toBeGreaterThan(55)
  })

  it('shares its frames when it is slow, whenever it began', () => {
    const [one, other] = [framesOf(1.3), framesOf(2.5, 25)]
    vi.advanceTimersByTime(1000)
    expect(one.frames.size).toBeLessThan(30)
    expect(one.frames.size).toBeGreaterThan(20)
    const shared = [...other.frames].filter((frame) => one.frames.has(frame))
    expect(shared.length).toBeGreaterThanOrEqual(other.frames.size - 1)
  })

  it('is left alone once it is told to stop', () => {
    const { frames, stop } = framesOf(1.3)
    vi.advanceTimersByTime(100)
    stop()
    const { size } = frames
    vi.advanceTimersByTime(500)
    expect(frames.size).toBe(size)
    expect(vi.getTimerCount()).toBe(0)
  })
})
