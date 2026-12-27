/** The marks every plot is made of. What stands for a series is drawn in `--c`,
 *  which `paintStyle` sets around it; scales, limits and the pointer are ink. Only
 *  what is out of its limits now is amber or red. */

import type { ReactNode } from 'react'
import type { LimitState, Limits } from '@/lib/dashboard/limits'
import { clockTicks, clockTime } from './clock'
import { snap } from './frame'
import { Glide } from './Glide'
import { TICK_OFFSET_PX, type PlotBox } from './layout'
import { cutAt, type Run } from './line'
import { beyondAll, betweenPath, excessPath, linePath, type Across } from './paths'
import { placeTicks, tickLabel, type Scale, type YOf } from './scale'
import type { Track } from './track'

/** A row's own lines and words are in pixels from the top of its plot. */
export interface Drawing {
  plot: PlotBox
  across: Across
  y: YOf
}

const DASHED = '6 4'

const down = (y: number) => `translate(0px,${snap(y)}px)`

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
      {limits && edge !== null ? (
        <OnScale scale={scale} height={height}>
          <rect x={left} y={edge} width={right - left} height={height - edge} className="fill-band" />
          <LimitLines left={left} right={right} y={y} limits={limits} />
        </OnScale>
      ) : (
        half && scale.ticks.length > 1 && <path d={`M${left} ${middle}H${right}`} className="stroke-rule" />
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
      vectorEffect="non-scaling-stroke"
    />
  )
}

/**
 * Holds marks drawn in pixels of a scale. When its top changes they are drawn
 * for the new one, and stretched so that they go there from where they stood on
 * the old. Nothing goes from a scale on which nothing stood.
 */
export function OnScale({
  scale: { top, used },
  height,
  children,
}: {
  scale: Scale
  height: number
  children: ReactNode
}) {
  return (
    <Glide
      key={String(used)}
      to={[1 / top]}
      place={(share) => {
        const stretch = share * top
        return `matrix(1,0,0,${stretch.toFixed(5)},0,${(height * (1 - stretch)).toFixed(3)})`
      }}
    >
      {children}
    </Glide>
  )
}

const TICK_TEXT = 'fill-ink-2 text-xs tabular-nums'

export function ScaleNumbers({
  plot: { left, right, height },
  y,
  scale,
  named = false,
  side = 'right',
}: {
  plot: PlotBox
  y: YOf
  scale: Scale
  named?: boolean
  side?: 'left' | 'right'
}) {
  return placeTicks(scale.ticks, y, height).map((tick) => (
    <Glide key={`${tick.value} ${height} ${scale.used}`} to={[tick.y]} place={down}>
      <text
        x={side === 'right' ? right + TICK_OFFSET_PX : left - 6}
        textAnchor={side === 'right' ? 'start' : 'end'}
        className={TICK_TEXT}
      >
        {tickLabel(tick, named)}
      </text>
    </Glide>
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
  return (
    <g data-drift="">
      {clockTicks(domain, right - left).map((t) => (
        <g key={t}>
          <path data-t={t} d={`M0 ${y}v4`} className="stroke-ink-2" strokeWidth={1.5} />
          <text data-t={t} data-whole="" y={y + 17} textAnchor="middle" className={TICK_TEXT}>
            {clockTime(t)}
          </text>
        </g>
      ))}
    </g>
  )
}

/** Holds marks drawn in seconds, and on a scale if they have one, and cuts them
 *  off at the plot's sides. The room above and below is for a line that runs
 *  along the plot's edge. */
export function OnTime({
  clip,
  plot: { left, right, height },
  scale,
  children,
}: {
  clip: string
  plot: PlotBox
  scale?: Scale
  children: ReactNode
}) {
  return (
    <>
      <clipPath id={clip}>
        <rect x={left} y={-2} width={right - left} height={height + 4} />
      </clipPath>
      <g clipPath={`url(#${clip})`}>
        <g data-marks="">
          {scale ? (
            <OnScale scale={scale} height={height}>
              {children}
            </OnScale>
          ) : (
            children
          )}
        </g>
      </g>
    </>
  )
}

/** The line, and behind it the lowest and highest reading of each of its
 *  points, so that no spike is lost. */
export function Line({
  runs,
  across,
  y,
  first = true,
  children,
}: {
  runs: readonly Run[]
  /** Those beside the first of several are thinner. */
  first?: boolean
  /** What lies over the envelope and under the line. */
  children?: ReactNode
} & Omit<Drawing, 'plot'>) {
  return (
    <>
      <path
        d={betweenPath(runs, across, ({ hi }) => y(hi), ({ lo }) => y(lo))}
        className="fill-(--c) opacity-35"
      />
      {children}
      <path
        d={linePath(runs, across, y)}
        fill="none"
        strokeLinejoin="round"
        strokeLinecap="round"
        // The group stretches time across; the stroke keeps its width.
        vectorEffect="non-scaling-stroke"
        className="stroke-(--c)"
        strokeWidth={first ? 2.25 : 1.75}
      />
    </>
  )
}

/** From a line's end to its name. */
const LEADER_PX = 7

/** A line's name at its end, joined to it where it had to move. */
export function LineName({
  name,
  x,
  line,
  aside,
}: {
  name: string
  /** The plot's right side. */
  x: number
  /** How far down the line is, and how far below that its name stands. */
  line: Track
  aside: Track
}) {
  return (
    <>
      <Glide
        along={[line, aside]}
        place={(end, off) => `matrix(1,${(off / LEADER_PX).toFixed(3)},0,1,${x},${snap(end)})`}
      >
        <path d={`M0 0h${LEADER_PX}`} className="stroke-(--c)" strokeWidth={1.25} />
      </Glide>
      <Glide along={[line, aside]} place={(end, off) => down(end + off + 4)}>
        <text x={x + 10} className="fill-ink text-xs font-bold">
          {name}
        </text>
      </Glide>
    </>
  )
}

/** What is over a limit now has an edge outside its fill, as a pointer has: on a
 *  series that is amber or red the fill alone would look like one that ended. */
export function RunningExcess({ d }: { d: string }) {
  return (
    <path
      d={d}
      className="fill-warn stroke-ink"
      strokeWidth={2.5}
      strokeLinejoin="round"
      paintOrder="stroke"
      vectorEffect="non-scaling-stroke"
    />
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
  const beyondWarning = cutAt(beyondAll(runs, limits.warning), since)
  const beyondCritical = cutAt(beyondAll(runs, limits.critical), since)
  return (
    <>
      <path
        d={excessPath(beyondWarning.before, across, y, limits.warning)}
        className="fill-(--c) opacity-75"
      />
      <RunningExcess d={excessPath(beyondWarning.after, across, y, limits.warning)} />
      <path d={excessPath(beyondCritical.after, across, y, limits.critical)} className="fill-crit" />
    </>
  )
}

/** The end of the line, pointed at from outside the scale. */
export function Pointer({
  plot: { right, height },
  line,
  state,
}: {
  plot: PlotBox
  /** How far down the line is. */
  line: Track
  state: LimitState | null
}) {
  return (
    <Glide key={height} along={[line]} place={(y) => down(Math.max(5, Math.min(height - 1, y)))}>
      <path
        d={`M${right + 1} 0l10 -6v12z`}
        strokeWidth={2.5}
        // Outside the fill. A state has an edge, or on a plot whose series is
        // red its red would say nothing.
        paintOrder="stroke"
        className={
          state?.level === 'critical'
            ? 'fill-crit stroke-ink'
            : state
              ? 'fill-warn stroke-ink'
              : 'fill-ink'
        }
      />
    </Glide>
  )
}

