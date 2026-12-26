import { textWidth } from '@/components/charts/labels'
import { scalesItsUnit } from '@/components/charts/scale'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { NOT_REPORTED } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { TimeWindow } from '@/types/events'
import { panelDensity } from '../panels/mode'
import { Value } from './Value'
import { inUnitOf, levelOf, readingText, reservedDigits, type Level, type ValueFormProps } from './figure'
import { useWindowStats } from './windowStats'

/** The sizes a table comes in, largest first. The smallest has no head and no
 *  rules, and the narrowest has each name over its value. */
const SIZES = [
  { name: 'large', row: 40, head: 24, figure: 28, px: 16, text: 'text-base' },
  { name: 'regular', row: 28, head: 20, figure: 20, px: 14, text: 'text-sm' },
  { name: 'compact', row: 19, head: 0, figure: 15, px: 12, text: 'text-xs' },
  { name: 'stacked', row: 36, head: 0, figure: 15, px: 12, text: 'text-xs' },
] as const
type Size = (typeof SIZES)[number]

const GAP_PX = 12
/** Over the first row where there is no head: the plate of its state reaches a
 *  little above it. */
const PLATE_PX = 2
/** From a name to the value under it, where that can get a plate: 4 px clear of
 *  it. */
const PLATE_LEAD_PX = 6
/** One line of a name over its value. */
const NAME_LINE_PX = 16
/** The average and the peak of the window, each with its gap. */
const STATS_PX = 112

/** The width a table's words need at a size, the current value at its longest. */
function needs(readings: readonly SeriesReading[], { px, figure }: Size) {
  const text = (words: string) => (textWidth(words) * px) / 12
  const widest = (width: (reading: SeriesReading) => number) => Math.max(...readings.map(width))
  const units = widest(
    (reading) => (textWidth(readingText(reading).unit) * Math.max(12, figure * 0.36)) / 12,
  )
  return {
    names: widest(({ label }) => text(label)),
    details: widest(({ label, detail }) => text(label) + (detail ? 4 + textWidth(detail) : 0)),
    values: widest((reading) =>
      reading.now.state === 'not-reported'
        ? textWidth(NOT_REPORTED)
        : (reservedDigits(reading) * textWidth('0', true) * figure) / 12 +
          (reading.limits ? 14 : 0) +
          (units > 0 ? 5 + units : 0),
    ),
    units,
  }
}

/** The digits a value has now, and the plate of one with limits. */
function valueWidth(reading: SeriesReading, figure: number): number {
  return (textWidth(readingText(reading).value, true) * figure) / 12 + (reading.limits ? 14 : 0)
}

const withUnit = (reading: SeriesReading, figure: number) =>
  valueWidth(reading, figure) + 5 + textWidth(readingText(reading).unit)

/** The lines a name over its value takes: a break between two words, or inside
 *  one longer than the row. */
function linesOf(name: string, width: number): number {
  let lines = 1
  let used = 0
  for (const word of name.split(' ')) {
    const wide = textWidth(word)
    if (used > 0 && used + wide > width) {
      lines += 1
      used = 0
    }
    lines += Math.ceil(wide / width) - 1
    used += wide + textWidth(' ')
  }
  return lines
}

/** The largest size that shows every row and every name whole, or the one that
 *  has the names over the values. The rows it cannot show are scrolled to. */
function sizeFor({ readings, size: box, panel }: ValueFormProps): Size {
  const largest = { large: 0, wide: 1, medium: 1, small: 2 }[panelDensity(panel)]
  const wide = (size: Size) => {
    const { names, values } = needs(readings, size)
    return names + GAP_PX + values <= box.width
  }
  return (
    SIZES.slice(largest, 3).find(
      (size) => size.head + readings.length * size.row <= box.height && wide(size),
    ) ?? (wide(SIZES[2]) ? SIZES[2] : SIZES[3])
  )
}

/**
 * Exact values: one row per reading, with the average and the peak of the
 * window where any of them has a history. Those two go before a name is cut
 * short, then what the value is out of.
 */
export function TableForm(props: ValueFormProps) {
  const { readings, size: box, window, outside } = props
  const size = sizeFor(props)
  const { names, details, values, units } = needs(readings, size)
  const ruled = size.head > 0
  // Where a value does not fit, its unit goes before a digit does, unless the
  // unit can change with the value.
  const stacked = size.name === 'stacked'
  const least = (reading: SeriesReading) =>
    (scalesItsUnit(reading.unit) ? withUnit : valueWidth)(reading, size.figure)
  const figure =
    stacked && readings.some((reading) => least(reading) > box.width) ? 12 : size.figure
  const unitless = (reading: SeriesReading) =>
    stacked && !scalesItsUnit(reading.unit) && withUnit(reading, figure) > box.width
  const spare = box.width - GAP_PX - values
  const detailed = ruled && details <= spare
  const kept =
    ruled &&
    (detailed ? details : names) + STATS_PX <= spare &&
    readings.some(({ history }) => history !== null)
  // Whole rows: one cut through the middle reads as a fault.
  const above = ruled ? size.head : PLATE_PX
  const leadOf = ({ limits }: SeriesReading) => (stacked && limits ? PLATE_LEAD_PX : 0)
  const heights = readings.map(
    (reading) =>
      size.row +
      leadOf(reading) +
      (stacked ? (linesOf(reading.label, box.width) - 1) * NAME_LINE_PX : 0),
  )
  const ends = heights.map((_, i) => above + heights.slice(0, i + 1).reduce((a, b) => a + b))
  const whole = ends.findLast((end) => end <= box.height) ?? ends[0]
  const scrolls = whole < ends[ends.length - 1]

  return (
    <div
      className="overflow-y-auto"
      style={{
        height: scrolls ? whole : box.height,
        paddingTop: ruled ? 0 : PLATE_PX,
      }}
      // In the tab order, so its rows can be scrolled to from the keyboard.
      {...(scrolls && { tabIndex: 0, role: 'group', 'aria-label': 'All values' })}
    >
      <table
        className={cn(
          'w-full border-collapse tabular-nums',
          size.text,
          stacked && 'block',
        )}
      >
        <thead className={ruled ? 'text-right text-xs text-ink-2' : 'sr-only'}>
          <tr className="[&>th]:pb-1 [&>th]:pl-3 [&>th]:font-normal">
            <th scope="col" className="pl-0! text-left">
              Metric
            </th>
            <th scope="col">Now</th>
            {kept && (
              <>
                <th scope="col">Average</th>
                <th scope="col">Peak</th>
              </>
            )}
          </tr>
        </thead>
        <tbody className={stacked ? 'block' : undefined}>
          {readings.map((reading, i) => (
            <Row
              key={reading.id}
              reading={reading}
              window={window}
              level={levelOf(outside, reading)}
              size={size}
              height={heights[i]}
              lead={leadOf(reading)}
              figure={figure}
              units={stacked ? 0 : units}
              unitless={unitless(reading)}
              detailed={detailed}
              kept={kept}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Row({
  reading,
  window,
  level,
  size,
  height,
  lead,
  figure,
  units,
  unitless,
  detailed,
  kept,
}: {
  reading: SeriesReading
  window: TimeWindow
  level: Level
  size: Size
  height: number
  /** Between a name and the value under it. */
  lead: number
  figure: number
  units: number
  unitless: boolean
  detailed: boolean
  kept: boolean
}) {
  const { label, detail } = reading
  const stacked = size.name === 'stacked'
  return (
    <tr
      className={cn(
        stacked ? 'flex flex-col justify-center' : '[&>td]:pl-3 [&>td]:text-right',
        size.head > 0 && 'border-t border-rule',
      )}
      style={{ height }}
    >
      {/* All the width the numbers leave, and no more than that. */}
      <th
        scope="row"
        title={detail ? `${label}, ${detail}` : label}
        className={cn(
          'text-left font-normal',
          stacked ? 'leading-4 wrap-anywhere text-ink-2' : 'w-full max-w-0 truncate',
        )}
      >
        <span>{label}</span>
        {detail && detailed && <span className="text-xs text-ink-2"> {detail}</span>}
      </th>
      <td>
        <div className={cn('flex', !stacked && 'justify-end')} style={{ marginTop: lead }}>
          <Value
            reading={reading}
            size={figure}
            level={level}
            unitWidth={units}
            unitless={unitless}
          />
        </div>
      </td>
      {kept && <Kept reading={reading} window={window} />}
    </tr>
  )
}

function Kept({ reading, window }: { reading: SeriesReading; window: TimeWindow }) {
  const stats = useWindowStats(reading, window)
  return (['average', 'peak'] as const).map((name) => {
    const { value, unit } = stats ? inUnitOf(reading, stats[name]) : { value: '', unit: '' }
    return (
      <td key={name} className="whitespace-nowrap">
        {`${value} ${unit}`.trim()}
      </td>
    )
  })
}
