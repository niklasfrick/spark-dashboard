import { textWidth } from '@/components/charts/labels'
import { usePaint } from '@/hooks/usePaint'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { cn } from '@/lib/utils'
import type { TimeWindow } from '@/types/events'
import { PLATE_PX as VALUE_PLATE_PX, SERIES_KEY_GAP_PX, SERIES_KEY_PX, panelDensity } from '../panels/mode'
import { SeriesKey } from '../PanelHeader'
import { Value } from './Value'
import {
  UNIT_GAP_PX,
  changesUnit,
  hasKeys,
  inUnitOf,
  levelOf,
  longestDetail,
  longestText,
  reservedWidth,
  withFullTotals,
  wordsWidth,
  type Level,
  type ValueFormProps,
} from './figure'
import { useWindowStats } from './windowStats'

/** The sizes a table comes in, largest first. The smallest has no head and no
 *  rules, and the narrowest has each name over its value. */
const SIZES = [
  { name: 'large', row: 40, head: 24, figure: 28, px: 16, gap: 12, text: 'text-base' },
  { name: 'regular', row: 28, head: 20, figure: 20, px: 14, gap: 12, text: 'text-sm' },
  { name: 'compact', row: 19, head: 0, figure: 15, px: 12, gap: 6, text: 'text-xs' },
  { name: 'stacked', row: 36, head: 0, figure: 15, px: 12, gap: 0, text: 'text-xs' },
] as const
type Size = (typeof SIZES)[number]

/** Over the first row where there is no head: the plate of its state reaches a
 *  little above it. */
const PLATE_PX = 2
/** From a name to the value under it, where that can get a plate: 4 px clear of
 *  it. */
const PLATE_LEAD_PX = 6
/** One line of a name over its value. */
const NAME_LINE_PX = 16

const NAMES_HEAD = 'Metric'

const plateOf = ({ limits }: SeriesReading) => (limits ? VALUE_PLATE_PX : 0)

/** The width of each column at a size, for the longest words it can have. */
function needs(readings: readonly SeriesReading[], { px, figure, head }: Size) {
  const widest = (width: (reading: SeriesReading) => number, least = 0) =>
    Math.ceil(Math.max(least, ...readings.map(width)))
  const name = ({ label }: SeriesReading) => textWidth(label, false, px)
  // The head of the names is never cut, so no name's column is narrower.
  const named = head > 0 ? textWidth(NAMES_HEAD) : 0
  const unitPx = Math.max(12, Math.round(figure * 0.36))
  const units = widest((reading) => textWidth(longestText(reading).unit, false, unitPx))
  return {
    names: widest(name, named),
    details: widest(
      (reading) =>
        name(reading) + (reading.detail ? 4 + textWidth(longestDetail(reading.detail)) : 0),
      named,
    ),
    values: widest((reading) =>
      reading.now.state === 'not-reported'
        ? wordsWidth(reading)
        : Math.max(
            wordsWidth(reading),
            textWidth(longestText(reading).value, true, figure) +
              plateOf(reading) +
              (units > 0 ? UNIT_GAP_PX + units : 0),
          ),
    ),
    units,
    stats: Math.max(
      Math.ceil(textWidth('Average')),
      widest((reading) => {
        const { value, unit } = longestText(reading)
        return textWidth(changesUnit(reading) ? `${value} ${unit}` : value, false, px)
      }),
    ),
  }
}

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
    return names + size.gap + values <= box.width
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
  const { names, details, values, units, stats } = needs(readings, size)
  const ruled = size.head > 0
  // Where a value does not fit, its unit goes before a digit does, unless the
  // unit can change with the value.
  const stacked = size.name === 'stacked'
  const least = (reading: SeriesReading) =>
    reservedWidth(reading, size.figure, changesUnit(reading) ? undefined : 0) + plateOf(reading)
  const figure =
    stacked && readings.some((reading) => least(reading) > box.width) ? 12 : size.figure
  const unitless = (reading: SeriesReading) =>
    stacked &&
    !changesUnit(reading) &&
    reservedWidth(reading, figure) + plateOf(reading) > box.width
  const spare = box.width - size.gap - values
  const detailed = ruled && details <= spare
  const besideNames = spare - (detailed ? details : names)
  const keptPx = 2 * (size.gap + stats)
  const kept = ruled && keptPx <= besideNames && readings.some(({ history }) => history !== null)
  // The marks take what the words leave, and totals in full what the marks do.
  const besideWords = besideNames - (kept ? keptPx : 0)
  const keyPx = SERIES_KEY_PX + SERIES_KEY_GAP_PX
  const keyed = !stacked && hasKeys(readings) && keyPx <= besideWords
  const empty = besideWords - (keyed ? keyPx : 0)
  const shown = withFullTotals(readings, (longer) =>
    stacked
      ? longer.every((reading) => reservedWidth(reading, figure) + plateOf(reading) <= box.width)
      : needs(longer, size).values <= values + empty,
  )
  // Whole rows: one cut through the middle reads as a fault.
  const above = ruled ? size.head : PLATE_PX
  const leadOf = ({ limits }: SeriesReading) => (stacked && limits ? PLATE_LEAD_PX : 0)
  // Without rules, air is what parts the rows: they take what there is of it.
  const row =
    size.name === 'compact'
      ? Math.max(size.row, Math.min(28, Math.floor((box.height - above) / readings.length)))
      : size.row
  const tall = readings.map(
    (reading) =>
      row +
      leadOf(reading) +
      (stacked ? (linesOf(reading.label, box.width) - 1) * NAME_LINE_PX : 0),
  )
  // The title over a table of one row says what it is.
  const nameless = stacked && readings.length === 1 && above + tall[0] > box.height
  const heights = nameless ? [box.height - above] : tall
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
              {NAMES_HEAD}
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
          {shown.map((reading, i) => (
            <Row
              key={reading.id}
              reading={reading}
              window={window}
              level={levelOf(outside, reading)}
              size={size}
              height={heights[i]}
              lead={nameless ? 0 : leadOf(reading)}
              nameless={nameless}
              figure={figure}
              widths={stacked ? null : { values: needs(shown, size).values, units, stats }}
              unitless={unitless(reading)}
              detailed={detailed}
              kept={kept}
              keyed={keyed}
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
  nameless,
  figure,
  widths,
  unitless,
  detailed,
  kept,
  keyed,
}: {
  reading: SeriesReading
  window: TimeWindow
  level: Level
  size: Size
  height: number
  /** Between a name and the value under it. */
  lead: number
  /** The name is left to a screen reader. */
  nameless: boolean
  figure: number
  /** Of its columns. Null for a value under its name. */
  widths: { values: number; units: number; stats: number } | null
  unitless: boolean
  detailed: boolean
  kept: boolean
  /** The mark of the series stands before its name. */
  keyed: boolean
}) {
  const paintOf = usePaint()
  const { label, detail, quiet } = reading
  const stacked = size.name === 'stacked'
  if (quiet) {
    // With the room of its rule, or the row above would move by half of that.
    return (
      <tr
        aria-hidden
        className={size.head > 0 ? 'border-t border-transparent' : undefined}
        style={{ height }}
      />
    )
  }
  return (
    <tr
      className={cn(
        stacked ? 'flex flex-col justify-center' : '[&>td]:text-right',
        size.gap === 12 && '[&>td]:pl-3',
        size.gap === 6 && '[&>td]:pl-1.5',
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
          nameless
            ? 'sr-only'
            : stacked
              ? 'leading-4 wrap-anywhere text-ink-2'
              : 'w-full max-w-0 truncate',
        )}
      >
        {keyed && (
          <SeriesKey color={paintOf(reading.color).color} kind="part" className="mr-1.5 inline-block" />
        )}
        <span>{label}</span>
        {detail && detailed && <span className="text-xs text-ink-2"> {detail}</span>}
      </th>
      <td>
        <div
          className={cn('flex', !stacked && 'justify-end')}
          style={{ marginTop: lead, width: widths?.values }}
        >
          <Value
            reading={reading}
            size={figure}
            level={level}
            unitWidth={widths?.units}
            unitless={unitless}
          />
        </div>
      </td>
      {kept && <Kept reading={reading} window={window} width={widths?.stats} />}
    </tr>
  )
}

function Kept({
  reading,
  window,
  width,
}: {
  reading: SeriesReading
  window: TimeWindow
  width: number | undefined
}) {
  const stats = useWindowStats(reading, window)
  return (['average', 'peak'] as const).map((name) => {
    const { value, unit } = stats ? inUnitOf(reading, stats[name]) : { value: '', unit: '' }
    return (
      <td key={name} className="whitespace-nowrap">
        <div style={{ width }}>{`${value} ${unit}`.trim()}</div>
      </td>
    )
  })
}
