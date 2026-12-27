import { useId } from 'react'
import { useTravelTime } from '@/hooks/useMetricsStore'
import { usePaint } from '@/hooks/usePaint'
import { paintStyle } from '@/lib/color/resolve'
import { Glide } from '@/components/charts/Glide'
import { textWidth } from '@/components/charts/labels'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { gaugeGrid } from '../panels/mode'
import { Value } from './Value'
import {
  inRange,
  levelOf,
  limitMarks,
  longestText,
  scaleLabel,
  scaleNumber,
  shareOfScale,
  type Level,
  type ValueFormProps,
} from './figure'
import { Pointer } from './marks'

/** The line that carries the name of one of several gauges. */
const NAME_PX = 18

/** Closeness to a full scale, one arc per reading. */
export function GaugeForm({ readings, size, outside }: ValueFormProps) {
  if (readings.length === 1) {
    return (
      <Gauge
        reading={readings[0]}
        {...size}
        level={levelOf(outside, readings[0])}
        longest={numberWidth(readings[0])}
        lists
      />
    )
  }

  const grid = gaugeGrid(readings, size) ?? { columns: 1, rows: 1 }
  const width = Math.floor(size.width / grid.columns)
  const height = Math.floor(size.height / grid.rows)
  const longest = Math.max(
    ...readings.filter(({ now }) => now.state !== 'not-reported').map(numberWidth),
  )
  return (
    <ul
      className="grid"
      style={{ gridTemplateColumns: `repeat(${grid.columns}, ${width}px)`, gridAutoRows: height }}
    >
      {readings.map((reading) => (
        <li key={reading.id} className="min-w-0">
          <p
            className="truncate px-1 text-center text-xs text-ink-2"
            style={{ lineHeight: `${NAME_PX}px` }}
          >
            {reading.label}
          </p>
          {reading.now.state !== 'not-reported' ? (
            <Gauge
              reading={reading}
              width={width - 8}
              height={height - NAME_PX - 4}
              level={levelOf(outside, reading)}
              longest={longest}
            />
          ) : (
            <div className="flex items-center justify-center" style={{ height: height - NAME_PX - 4 }}>
              <Value reading={reading} size={20} />
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

/** The width of a reading's longest number, against its size. */
const numberWidth = (reading: SeriesReading) => textWidth(longestText(reading).value, true, 100) / 100

/** Under this height an arc of 240 degrees leaves its value no room. */
const HALF_BELOW_PX = 100
/** From this width the scale's numbers fit beside the arc. */
const NUMBERS_FROM_PX = 240
/** From the arc to a number beside it, and the least room for one at a side. */
const NUMBER_LEAD_PX = 8
const NUMBERS_SIDE_PX = 30
/** Room for the numbers above and below. */
const NUMBERS_ENDS_PX = 34
/** Two lines of limits under an arc too narrow for numbers. */
const LIMIT_LINES_PX = 36

const radians = (degrees: number) => (degrees * Math.PI) / 180

function Gauge({
  reading,
  width,
  height,
  level,
  longest,
  lists = false,
}: {
  reading: SeriesReading
  width: number
  height: number
  level: Level
  /** The number its figure has room for, as `numberWidth`: the longest of any
   *  gauge beside it, so that all of them are one size. */
  longest: number
  /** It has the panel to itself, so it may name its limits under the arc and
   *  the middle of its scale over it, where one of several has its name. */
  lists?: boolean
}) {
  const { now, max } = reading
  const painted = usePaint()(reading.color)
  const ms = useTravelTime()
  const clip = useId()
  const limits = limitMarks(reading)
  const half = height < HALF_BELOW_PX
  const sweep = half ? 90 : 120
  const numbers = !half && width >= NUMBERS_FROM_PX
  const listed = lists && !half && !numbers && limits.length > 0 && height >= width * 0.75 + 40

  const drawn = height - (listed ? LIMIT_LINES_PX : 0)
  // An arc of 240 degrees is one and a half radii high.
  const side = numbers
    ? Math.max(
        NUMBERS_SIDE_PX,
        ...limits.map((limit) => NUMBER_LEAD_PX + textWidth(scaleNumber(limit.value, reading))),
      )
    : 4
  const ends = numbers ? NUMBERS_ENDS_PX : 4
  const radius = Math.max(
    20,
    Math.floor(
      half
        ? Math.min(width / 2 - 2, drawn - 2)
        : Math.min(width / 2 - side, (drawn - ends) / 1.5),
    ),
  )
  const thickness = Math.max(8, Math.round(radius * 0.15))
  const x = width / 2
  const y = half
    ? (drawn - radius) / 2 + radius
    : (drawn - radius * 1.5 - (numbers ? NUMBERS_ENDS_PX : 2)) / 2 + radius + (numbers ? 14 : 1)

  const angle = (value: number) => (shareOfScale(value, reading) * 2 - 1) * sweep
  const at = (r: number, degrees: number) => {
    const turn = radians(degrees - 90)
    return [x + r * Math.cos(turn), y + r * Math.sin(turn)].map((n) => n.toFixed(1))
  }
  const arc = (from: number, to: number) => {
    const r = radius - thickness / 2
    return `M${at(r, from).join(' ')}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${at(r, to).join(' ')}`
  }

  const value = now.state === 'value' ? angle(now.value) : null
  /** Turned from the top of the arc. */
  const turned = (degrees: number) =>
    `translate(${x}px,${y}px) rotate(${degrees}deg) translate(${-x}px,${-y}px)`
  const band = inRange(reading)
  const pointer = 13 * (half ? 0.75 : Math.max(1, radius / 80))
  const inner = radius - thickness - pointer
  const figure = Math.max(
    20,
    Math.floor(
      Math.min(half ? radius * 0.45 : inner * 0.8, (inner * 1.45) / longest) / 4,
    ) * 4,
  )

  return (
    <div className="relative" style={{ width, height }}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={scaleLabel(reading)}
        className="absolute inset-0 overflow-visible"
        style={paintStyle(painted)}
        fill="none"
      >
        <path d={arc(-sweep, sweep)} className="stroke-plot" strokeWidth={thickness} />
        {band && band[1] > band[0] && (
          <path
            d={arc((band[0] * 2 - 1) * sweep, (band[1] * 2 - 1) * sweep)}
            className="stroke-band"
            strokeWidth={thickness}
          />
        )}
        {value !== null && (
          // Two halves of an arc. One ends at the value, and the other as far
          // up as the top, so together they reach back to zero. What of them
          // is turned out of the scale is cut off or covered.
          <g clipPath={`url(#${clip})`}>
            <clipPath id={clip}>
              <rect width={width} height={Math.ceil(y - radius * Math.cos(radians(sweep)))} />
            </clipPath>
            {[Math.min(0, value), value].map((degrees, i) => (
              <Glide key={`${i} ${width} ${height}`} to={[degrees]} ms={ms} place={turned}>
                {level && (
                  <path
                    d={arc(-sweep, 0)}
                    className="stroke-ink"
                    strokeWidth={thickness * 0.44 + 2.5}
                  />
                )}
                <path
                  d={arc(-sweep, 0)}
                  className={
                    level === 'critical' ? 'stroke-crit' : level ? 'stroke-warn' : 'stroke-(--c)'
                  }
                  strokeWidth={thickness * 0.44}
                />
              </Glide>
            ))}
            <path
              d={arc(sweep, 360 - sweep)}
              className="stroke-panel"
              strokeWidth={thickness * 0.44 + 4}
            />
          </g>
        )}
        {limits.map((limit) => (
          <path
            key={limit.value}
            d={`M${at(radius - thickness, angle(limit.value)).join(' ')}L${at(radius + 4, angle(limit.value)).join(' ')}`}
            className="stroke-ink-2"
            strokeWidth={1.5}
          />
        ))}
        {value !== null && (
          <Glide key={`pointer ${width} ${height}`} to={[value]} ms={ms} place={turned}>
            {/* It crosses the scale where the pointer touches it, so the
                reading never ends in empty space. */}
            <path
              d={`M${x} ${y - radius + thickness}V${y - radius - 1}`}
              className="stroke-ink"
              strokeWidth={2.5}
            />
            <Pointer x={x} y={y - radius + thickness} turn={90} level={level} length={pointer} />
          </Glide>
        )}
        {numbers && (
          <ArcNumbers reading={reading} radius={radius} thickness={thickness} at={at} half={lists} />
        )}
        {listed &&
          limits.map(({ name = 'target', value: limit }, i) => (
            <text
              key={limit}
              x={x}
              y={y + radius * 0.5 + 24 + i * 16}
              textAnchor="middle"
              className="fill-ink-2 text-xs"
            >
              {name[0].toUpperCase() + name.slice(1)} {scaleNumber(limit, reading)}
            </text>
          ))}
      </svg>
      {max !== null && (
        <div
          className="absolute flex -translate-x-1/2 -translate-y-1/2 justify-center"
          style={{
            left: x,
            top: half ? y - figure * 0.6 : y,
            // Words keep off the arc.
            width: value === null ? (radius - thickness) * 1.7 : 'max-content',
          }}
        >
          <Value reading={reading} size={figure} unitShare={0.3} level={level} stacked={!half} />
        </div>
      )}
    </div>
  )
}

/** The least two numbers may stand apart along the arc. The lower one stays. */
const NUMBER_GAP_PX = 20

function ArcNumbers({
  reading,
  radius,
  thickness,
  at,
  half,
}: {
  reading: SeriesReading
  radius: number
  thickness: number
  at: (radius: number, degrees: number) => string[]
  /** The middle of a scale without limits. */
  half: boolean
}) {
  const max = reading.max ?? 0
  const limits = limitMarks(reading).map(({ value }) => value)
  const values = limits.length > 0 || !half ? [0, ...limits, max] : [0, max / 2, max]
  const turn = (value: number) => (shareOfScale(value, reading) * 2 - 1) * 120

  const shown: number[] = []
  for (const value of values) {
    const last = shown.at(-1)
    if (last === undefined || radians(turn(value) - turn(last)) * radius >= NUMBER_GAP_PX) {
      shown.push(value)
    }
  }
  return shown.map((value) => {
    const degrees = turn(value)
    const end = Math.abs(degrees) >= 119
    const [x, y] = at(end ? radius - thickness / 2 : radius + NUMBER_LEAD_PX, degrees).map(Number)
    return (
      <text
        key={value}
        x={x}
        y={end ? y + thickness * 0.6 + 10 : y + (Math.abs(degrees) < 60 ? 1 : 4)}
        textAnchor={end || Math.abs(degrees) < 8 ? 'middle' : degrees < 0 ? 'end' : 'start'}
        className="fill-ink-2 text-xs tabular-nums"
      >
        {scaleNumber(value, reading)}
      </text>
    )
  })
}
