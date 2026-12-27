import { useContext, useLayoutEffect, useRef, type SVGProps } from 'react'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import { AxisEndContext, DrawnSource, frameTime, type AxisEnd } from './frame'
import { valueAt, type Track } from './track'

/** What a plot takes to another scale. Rare, so it may be over before the next
 *  sample. */
const GLIDE_MS = 500

/** One of the numbers a mark's place is made of. */
interface Part {
  to: number | Track
  /** How far it was from where it should be when that last changed, at `since`.
   *  Made up for evenly in `ms`, and never past any value on the way. */
  off: number
  since: number
  ms: number
  least: number
  most: number
}

interface Motion {
  parts: Part[]
  axis: AxisEnd
  source: string
  animation: Animation | null
}

const aim = (to: number | Track, end: number) => (typeof to === 'number' ? to : valueAt(to, end))

/** The numbers at a time on the page's clock. */
function partsAt({ parts, axis }: Pick<Motion, 'parts' | 'axis'>, now: number): number[] {
  const end = axis.at(now)
  return parts.map(({ to, off, since, ms, least, most }) => {
    const there = aim(to, end)
    if (off === 0 || now >= since + ms) return there
    return Math.min(most, Math.max(least, there + off * (1 - (now - since) / ms)))
  })
}

/** The times from now on between which a mark goes straight. */
function turnsOf({ parts, axis }: Pick<Motion, 'parts' | 'axis'>, now: number): number[] {
  const end = axis.at(now)
  const turns = parts.flatMap(({ to, off, since, ms }) => {
    const over = off === 0 ? [] : [since + ms]
    if (typeof to === 'number' || !axis.runs) return over
    return [...over, ...to.flatMap(({ t }) => (t > end ? whenAt(axis, t, now) : []))]
  })
  return [...new Set(turns)].filter((turn) => turn > now).sort((a, b) => a - b)
}

/** When the axis ends at a time to come. It runs within a tenth of real time, so
 *  each guess is ten times closer than the one before. */
function whenAt(axis: AxisEnd, end: number, now: number): number {
  let at = now
  for (let i = 0; i < 4; i++) at += end - axis.at(at)
  return at
}

/**
 * Holds marks whose place changes, and moves them there evenly, never past it
 * and from wherever they are by then. A number in `to` is gone to in `ms`. A
 * track in `along` is followed at the end of the time axis, so what stands at
 * the end of a line stays on it, and rests only when no sample came in time. A
 * number itself and the color of a state are drawn by React, so those change at
 * once.
 *
 * With each render the browser is told the way from there on, and goes it by
 * itself. A script that moved the marks, or one that changed its shape, would
 * have the page styled and painted again in every frame.
 *
 * Marks that have to be somewhere else at once, as with a new size of their box,
 * are given another `key`.
 */
export function Glide({
  to = [],
  along = [],
  ms = GLIDE_MS,
  place,
  ...group
}: Omit<SVGProps<SVGGElement>, 'to' | 'style'> & {
  to?: readonly number[]
  along?: readonly Track[]
  ms?: number
  /** The CSS transform at a place on the way: the numbers of `to`, then those of
   *  `along`. */
  place: (...at: number[]) => string
}) {
  const element = useRef<SVGGElement>(null)
  const motion = useRef<Motion>(null)
  const still = usePrefersReducedMotion()
  const source = useContext(DrawnSource)
  const axis = useContext(AxisEndContext)

  // After every commit, before paint: what this render drew has no place yet.
  useLayoutEffect(() => {
    // A mark on its way goes on from the frame it was seen in, however long ago
    // a slow page drew that. Where nothing moves there may be none for a while.
    const now = motion.current?.animation?.playState === 'running' ? frameTime() : performance.now()
    const end = axis.at(now)
    const before = !still && motion.current?.source === source ? motion.current : null
    const from = before && partsAt(before, now)
    const parts = [...to, ...along].map((to, i): Part => {
      const part = before?.parts[i]
      if (part?.to === to) return part
      const there = aim(to, end)
      const at = from?.[i] ?? there
      const ahead = typeof to === 'number' ? [] : to.flatMap(({ t, value }) => (t > end ? value : []))
      const way = [at, there, ...ahead]
      // Not what adding numbers up leaves over.
      const off = Math.abs(at - there) > 1e-9 * Math.max(Math.abs(at), Math.abs(there)) ? at - there : 0
      return { to, off, since: now, ms, least: Math.min(...way), most: Math.max(...way) }
    })

    const turns = turnsOf({ parts, axis }, now)
    const until = turns.at(-1) ?? now
    const way = [now, ...turns].map((turn) => ({
      transform: place(...partsAt({ parts, axis }, turn)),
      offset: turns.length > 0 ? (turn - now) / (until - now) : 1,
    }))
    motion.current?.animation?.cancel()
    let animation: Animation | null = null
    if (way.some(({ transform }) => transform !== way[0].transform)) {
      // Its first frame may be of a time just before this one.
      animation = element.current!.animate(way, { duration: until - now, fill: 'backwards' })
      animation.startTime = now
    }
    element.current!.style.transform = way.at(-1)!.transform
    motion.current = { parts, axis, source, animation }
  })

  return <g ref={element} {...group} />
}
