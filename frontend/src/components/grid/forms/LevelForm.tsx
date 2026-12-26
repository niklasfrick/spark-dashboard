import { textWidth } from '@/components/charts/labels'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { NARROW_LEVEL_FIGURE_PX, NARROW_PX, levelGrid, panelDensity } from '../panels/mode'
import { Value } from './Value'
import {
  FIGURE_MIN_PX,
  figureThatFits,
  inRange,
  levelOf,
  limitMarks,
  reservedWidth,
  scaleLabel,
  scaleNumber,
  shareOfScale,
  type Level,
  type ValueFormProps,
} from './figure'
import { INK_EDGE, Pointer } from './marks'

const GAP_PX = 8
/** How far the plate of a state reaches past its digits, above and below. */
const PLATE_PX = 3
/** From this height a row of several has numbers under its scale. */
const NUMBERED_ROW_PX = 84
/** A scale any higher says no more. */
const SCALE_MAX_PX = 130

/** The same closeness as a gauge in a flat box, or a row per reading. */
export function LevelForm(props: ValueFormProps) {
  const { readings, size, panel, outside } = props
  if (readings.length > 1) return <Levels {...props} />

  const [reading] = readings
  const level = levelOf(outside, reading)
  // In a low, wide panel the header has the value: `headerFigures`.
  const headed = panelDensity(panel) === 'small' && panel.width >= NARROW_PX
  const figure = headed
    ? 0
    : figureThatFits(
        reading,
        { width: size.width, height: Math.max(FIGURE_MIN_PX, panel.height * 0.29) },
        0.3,
      )
  const scale = Math.min(SCALE_MAX_PX, size.height - (headed ? 0 : figure + GAP_PX + 2 * PLATE_PX))

  return (
    <div className="flex h-full flex-col justify-center" style={{ gap: GAP_PX }}>
      {!headed && (
        <div style={{ padding: `${PLATE_PX}px 0` }}>
          <Value reading={reading} size={figure} unitShare={0.3} level={level} />
        </div>
      )}
      <Scale reading={reading} level={level} width={size.width} height={scale} />
    </div>
  )
}

/** One row per reading: name, scale, value. In a narrow box the scale goes
 *  below the other two. */
function Levels({ readings, size, panel, outside }: ValueFormProps) {
  const grid = levelGrid(readings.length, size) ?? { columns: 1, rows: readings.length, narrow: true }
  const gutter = 16
  const width = Math.floor((size.width - gutter * (grid.columns - 1)) / grid.columns)
  const height = Math.floor(size.height / grid.rows)
  const large = panelDensity(panel) === 'large'
  // Rows this far apart have room for the numbers that explain them.
  const numbered = !grid.narrow && height >= NUMBERED_ROW_PX
  const figure = height >= 40 && large ? 28 : height >= 28 && !grid.narrow ? 20 : NARROW_LEVEL_FIGURE_PX

  const names = Math.ceil(
    Math.min(width * 0.4, Math.max(...readings.map(({ label }) => label.length * 7.4))),
  )
  // The plate of a state has a margin of its own.
  const values = Math.max(...readings.map((reading) => reservedWidth(reading, figure))) + 14
  const scale = grid.narrow ? width : width - names - values - 2 * 10

  return (
    <ul
      className="grid h-full grid-flow-col"
      style={{
        gridTemplateRows: `repeat(${grid.rows}, ${height}px)`,
        gridAutoColumns: width,
        columnGap: gutter,
        alignContent: 'space-around',
      }}
    >
      {readings.map((reading) => {
        const level = levelOf(outside, reading)
        const name = (
          <span className="truncate text-xs text-ink-2" title={reading.label}>
            {reading.label}
          </span>
        )
        const value = (
          <div className="flex justify-end">
            <Value reading={reading} size={figure} level={level} />
          </div>
        )
        const bar = (
          <Scale
            reading={reading}
            level={level}
            width={scale}
            height={grid.narrow ? height - 20 : Math.min(numbered ? 64 : large ? 40 : 34, height)}
            bare={!numbered}
          />
        )
        return grid.narrow ? (
          <li key={reading.id} className="flex min-w-0 flex-col justify-center">
            <div className="flex items-center justify-between gap-2" style={{ height: 18 }}>
              {name}
              {value}
            </div>
            {bar}
          </li>
        ) : (
          <li
            key={reading.id}
            className="grid min-w-0 items-center gap-2.5"
            style={{ gridTemplateColumns: `${names}px ${scale}px ${values}px` }}
          >
            {name}
            {bar}
            {value}
          </li>
        )
      })}
    </ul>
  )
}

/** Room above the scale for the pointer, and below for the ends of the ticks. */
const ABOVE_PX = 11
/** From here the numbers fit under the scale. */
const NUMBERS_FROM_PX = 44
/** From here the limits are named. */
const NAMES_FROM_PX = 380

function Scale({
  reading,
  level,
  width,
  height,
  bare = false,
}: {
  reading: SeriesReading
  level: Level
  width: number
  height: number
  /** One of several, which has no numbers under it. */
  bare?: boolean
}) {
  const { now } = reading
  const numbers = !bare && height >= NUMBERS_FROM_PX
  const thick = Math.max(10, Math.min(bare ? 20 : 72, height - (numbers ? 32 : 12)))
  const fill = Math.round(thick * 0.44)
  const x = (value: number) => shareOfScale(value, reading) * width
  const band = inRange(reading)
  const value = now.state === 'value' ? x(now.value) : null

  return (
    <svg
      width={width}
      height={numbers ? thick + 32 : thick + 12}
      role="img"
      aria-label={scaleLabel(reading)}
      className="shrink-0 overflow-visible"
    >
      <rect y={ABOVE_PX} width={width} height={thick} className="fill-plot" />
      {band && (
        <rect
          x={band[0] * width}
          y={ABOVE_PX}
          width={(band[1] - band[0]) * width}
          height={thick}
          className="fill-band"
        />
      )}
      {value !== null && (
        <rect
          y={ABOVE_PX + (thick - fill) / 2}
          width={value}
          height={fill}
          strokeWidth={1.25}
          className={
            level === 'warning'
              ? `fill-warn ${INK_EDGE}`
              : level === 'critical'
                ? 'fill-crit'
                : 'fill-mark'
          }
        />
      )}
      {limitMarks(reading).map((limit) => (
        <path
          key={limit.value}
          d={`M${x(limit.value)} ${ABOVE_PX}v${thick + (numbers ? 5 : 0)}`}
          className="stroke-ink-2"
          strokeWidth={1.5}
        />
      ))}
      {value !== null && <Pointer x={value} y={ABOVE_PX} turn={-90} level={level} />}
      {numbers && <ScaleNumbers reading={reading} width={width} y={ABOVE_PX + thick + 18} />}
    </svg>
  )
}

/** Zero, the limits and the top. A name that does not fit goes first, then a
 *  number too close to the one before it. */
function ScaleNumbers({ reading, width, y }: { reading: SeriesReading; width: number; y: number }) {
  const max = reading.max ?? 0
  const named = width >= NAMES_FROM_PX
  const limits = limitMarks(reading)
  const numbers: { value: number; name?: string }[] = [
    { value: 0 },
    ...(limits.length > 0 ? limits : [{ value: max / 2 }]),
    { value: max },
  ]

  let taken = -Infinity
  return numbers.map(({ value, name }) => {
    const number = scaleNumber(value, reading)
    const middle = shareOfScale(value, reading) * width
    const place = (text: string) => {
      const wide = textWidth(text)
      const left = Math.min(width - wide, Math.max(0, middle - wide / 2))
      if (left < taken + 8) return null
      // At an edge it is held by that edge, however wide its letters come out.
      const held =
        middle - wide / 2 <= 0
          ? ({ x: 0, textAnchor: 'start' } as const)
          : middle + wide / 2 >= width
            ? ({ x: width, textAnchor: 'end' } as const)
            : ({ x: middle, textAnchor: 'middle' } as const)
      return { text, held, right: left + wide }
    }
    const placed = (named && name && place(`${number} ${name}`)) || place(number)
    if (!placed) return null
    taken = placed.right
    return (
      <text
        key={value}
        {...placed.held}
        y={y}
        className="fill-ink-2 text-xs tabular-nums"
      >
        {placed.text}
      </text>
    )
  })
}
