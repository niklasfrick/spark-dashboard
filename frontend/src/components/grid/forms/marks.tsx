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

/** A triangle outside the scale with its tip on the current value. A state has an
 *  edge: by day amber alone is too weak, and a series may be amber or red. */
export function Pointer({ x, y, turn, level, length = 10 }: PointerProps) {
  return (
    <path
      d={`M0 0L${length} ${-length * 0.6}V${length * 0.6}z`}
      transform={`translate(${x} ${y}) rotate(${turn})`}
      className={
        level === 'warning'
          ? 'fill-warn stroke-ink'
          : level === 'critical'
            ? 'fill-crit stroke-ink'
            : 'fill-ink'
      }
      strokeWidth={1.25}
    />
  )
}
