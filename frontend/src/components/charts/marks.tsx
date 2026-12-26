/** The marks every plot is made of. All are neutral; what is out of its limits
 *  now is the one thing with a colour. */

import type { ReactNode } from 'react'
import type { LimitState, Limits } from '@/lib/dashboard/limits'
import { clockTicks, clockTime } from './clock'
import { TICK_OFFSET_PX, type PlotBox } from './layout'
import { cutAt, type Run } from './line'
import { beyondAll, betweenPath, excessPath, linePath, type Across } from './paths'
import { placeTicks, tickLabel, type Scale, type Tick, type YOf } from './scale'

/** A row's own lines and words are in pixels from the top of its plot. */
export interface Drawing {
  plot: PlotBox
  across: Across
  y: YOf
}

const DASHED = '6 4'

/** The plot's ground, the part of it that is in range, and its lines across:
 *  the limits, or one at half the scale. */
export function Ground({
  plot: { left, right, height },
  y,
  scale,
  limits,
  half = true,
}: {
  plot: PlotBox
  y: YOf
  scale: Scale
  limits: Limits | null
  half?: boolean
}) {
  const edge = limits && y(limits.warning)
  const middle = Math.round(y(scale.top / 2)) + 0.5
  return (
    <>
      <rect x={left} width={right - left} height={height} className="fill-plot" />
      {limits && edge !== null && (
        <rect
          x={left}
          y={limits.below ? 0 : edge}
          width={right - left}
          height={limits.below ? edge : height - edge}
          className="fill-band"
        />
      )}
      {limits ? (
        <LimitLines left={left} right={right} y={y} limits={limits} />
      ) : (
        half && <path d={`M${left} ${middle}H${right}`} className="stroke-rule" />
      )}
    </>
  )
}

export function LimitLines({
  left,
  right,
  y,
  limits,
}: {
  left: number
  right: number
  y: YOf
  limits: Limits
}) {
  return (
    <path
      d={`M${left} ${y(limits.warning)}H${right}M${left} ${y(limits.critical)}H${right}`}
      className="stroke-ink-2"
      strokeWidth={1.5}
      strokeDasharray={DASHED}
    />
  )
}

const TICK_TEXT = 'fill-ink-2 text-xs tabular-nums'

export function ScaleNumbers({
  plot: { left, right, height },
  y,
  ticks,
  named = false,
  side = 'right',
}: {
  plot: PlotBox
  y: YOf
  ticks: readonly Tick[]
  named?: boolean
  side?: 'left' | 'right'
}) {
  return placeTicks(ticks, y, height).map((tick) => (
    <text
      key={tick.value}
      x={side === 'right' ? right + TICK_OFFSET_PX : left - 6}
      y={tick.y}
      textAnchor={side === 'right' ? 'start' : 'end'}
      className={TICK_TEXT}
    >
      {tickLabel(tick, named)}
    </text>
  ))
}

/** Whole minutes along the bottom of a plot, at `y`. */
export function ClockMarks({
  domain,
  plot: { left, right },
  y,
}: {
  domain: [number, number]
  plot: PlotBox
  y: number
}) {
  return clockTicks(domain, right - left).map((t) => (
    <g key={t}>
      <path data-t={t} d={`M0 ${y}v4`} className="stroke-ink-2" strokeWidth={1.5} />
      <text data-t={t} data-whole="" y={y + 17} textAnchor="middle" className={TICK_TEXT}>
        {clockTime(t)}
      </text>
    </g>
  ))
}

/** Holds marks drawn in seconds, and cuts them off at the plot's sides. The
 *  room above and below is for a line that runs along the plot's edge. */
export function OnTime({
  clip,
  plot: { left, right, height },
  children,
}: {
  clip: string
  plot: PlotBox
  children: ReactNode
}) {
  return (
    <>
      <clipPath id={clip}>
        <rect x={left} y={-2} width={right - left} height={height + 4} />
      </clipPath>
      <g clipPath={`url(#${clip})`}>
        <g data-marks="">{children}</g>
      </g>
    </>
  )
}

/** The first line, and those beside it. */
const LINE = [
  { className: 'stroke-ink', strokeWidth: 2.25 },
  { className: 'stroke-series-2', strokeWidth: 1.75 },
  { className: 'stroke-series-3', strokeWidth: 1.75 },
]

/** The line, and behind it the lowest and highest reading of each of its
 *  points, so that no spike is lost. `rank` is its place among several. */
export function Line({
  runs,
  across,
  y,
  rank = 0,
  children,
}: {
  runs: readonly Run[]
  rank?: number
  /** What lies over the envelope and under the line. */
  children?: ReactNode
} & Omit<Drawing, 'plot'>) {
  return (
    <>
      <path
        d={betweenPath(runs, across, ({ hi }) => y(hi), ({ lo }) => y(lo))}
        className="fill-mark opacity-35"
      />
      {children}
      <path
        d={linePath(runs, across, y)}
        fill="none"
        strokeLinejoin="round"
        strokeLinecap="round"
        // The group stretches time across; the stroke keeps its width.
        vectorEffect="non-scaling-stroke"
        {...LINE[rank]}
      />
    </>
  )
}

/** A line's name at its end, joined to it where it had to move. */
export function LineName({
  rank,
  name,
  x,
  end,
  y,
}: {
  rank: number
  name: string
  /** The plot's right side. */
  x: number
  /** Where the line ends, and where its name stands. */
  end: number
  y: number
}) {
  return (
    <>
      <path d={`M${x} ${end}L${x + 7} ${y}`} className={LINE[rank].className} strokeWidth={1.25} />
      <text x={x + 10} y={y + 4} className="fill-ink text-xs font-bold">
        {name}
      </text>
    </>
  )
}

/** What lies between a limit and the line beyond it. Only the excursion still
 *  running, which began at `since`, has the state's colour. */
export function Excess({
  runs,
  across,
  y,
  limits,
  since,
}: {
  runs: readonly Run[]
  limits: Limits
  since: number | null
} & Omit<Drawing, 'plot'>) {
  const beyondWarning = cutAt(beyondAll(runs, limits.warning, limits.below), since)
  const beyondCritical = cutAt(beyondAll(runs, limits.critical, limits.below), since)
  return (
    <>
      <path
        d={excessPath(beyondWarning.before, across, y, limits.warning)}
        className="fill-mark opacity-75"
      />
      <path d={excessPath(beyondWarning.after, across, y, limits.warning)} className="fill-warn" />
      <path d={excessPath(beyondCritical.after, across, y, limits.critical)} className="fill-crit" />
    </>
  )
}

/** The current value, pointed at from outside the scale. */
export function Pointer({
  plot: { right, height },
  y,
  value,
  state,
}: {
  plot: PlotBox
  y: YOf
  value: number
  state: LimitState | null
}) {
  const at = Math.max(5, Math.min(height - 1, y(value)))
  return (
    <path
      d={`M${right + 1} ${at}l10 -6v12z`}
      strokeWidth={2.5}
      // Outside the fill: amber by day needs the ink's edge.
      paintOrder="stroke"
      className={
        state?.level === 'critical'
          ? 'fill-crit'
          : state
            ? 'fill-warn stroke-on-warn'
            : 'fill-ink'
      }
    />
  )
}

