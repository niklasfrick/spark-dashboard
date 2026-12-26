import type { Level } from './figure'

/** What a gauge and a level are drawn from. The same signs in both. */

interface PointerProps {
  x: number
  y: number
  /** Which way it points, in degrees clockwise. 0 is left. */
  turn: number
  level: Level
  length?: number
}

/** A triangle outside the scale with its tip on the current value. */
export function Pointer({ x, y, turn, level, length = 10 }: PointerProps) {
  return (
    <path
      d={`M0 0L${length} ${-length * 0.6}V${length * 0.6}z`}
      transform={`translate(${x} ${y}) rotate(${turn})`}
      className={
        level === 'warning'
          ? `fill-warn ${INK_EDGE}`
          : level === 'critical'
            ? 'fill-crit'
            : 'fill-ink'
      }
      strokeWidth={1.25}
    />
  )
}

/** By day amber alone is too weak against the light ground. */
export const INK_EDGE = 'stroke-on-warn [[data-theme=night]_&]:stroke-none'
