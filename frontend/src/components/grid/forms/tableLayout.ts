import { textWidth } from '@/components/charts/labels'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { PLATE_PX, SERIES_KEY_GAP_PX, SERIES_KEY_PX, panelDensity } from '../panels/mode'
import {
  UNIT_GAP_PX,
  changesUnit,
  hasKeys,
  longestDetail,
  longestText,
  reservedWidth,
  wordsWidth,
  type LayoutProps,
} from './figure'

/** The sizes a table comes in, largest first. The smallest has no head and no
 *  rules, and the narrowest has each name over its value. */
const SIZES = [
  { name: 'large', row: 40, head: 24, figure: 28, px: 16, gap: 12, text: 'text-base' },
  { name: 'regular', row: 28, head: 20, figure: 20, px: 14, gap: 12, text: 'text-sm' },
  { name: 'compact', row: 19, head: 0, figure: 15, px: 12, gap: 6, text: 'text-xs' },
  { name: 'stacked', row: 36, head: 0, figure: 15, px: 12, gap: 0, text: 'text-xs' },
] as const
export type TableSize = (typeof SIZES)[number]

export const NAMES_HEAD = 'Metric'

export const plateOf = ({ limits }: SeriesReading) => (limits ? PLATE_PX : 0)

/** The width of each column at a size, for the longest words it can have. */
export function needs(readings: readonly SeriesReading[], { px, figure, head }: TableSize) {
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
        // A total has no average and no peak, so its digits need no room here.
        const { value, unit } = longestText({ ...reading, fullTo: undefined })
        return textWidth(changesUnit(reading) ? `${value} ${unit}` : value, false, px)
      }),
    ),
  }
}

/** The largest size that shows every row and every name whole, or the one that
 *  has the names over the values. The rows it cannot show are scrolled to. */
function sizeFor({ readings, size: box, panel }: LayoutProps): TableSize {
  const largest = { large: 0, wide: 1, medium: 1, small: 2 }[panelDensity(panel)]
  const wide = (size: TableSize) => {
    const { names, values } = needs(readings, size)
    return names + size.gap + values <= box.width
  }
  return (
    SIZES.slice(largest, 3).find(
      (size) => size.head + readings.length * size.row <= box.height && wide(size),
    ) ?? (wide(SIZES[2]) ? SIZES[2] : SIZES[3])
  )
}

/** How a table shows these readings in its box. `empty` is the width that no
 *  column takes. */
export function tableLayout(props: LayoutProps) {
  const { readings, size: box } = props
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
  // The marks take what the words leave.
  const besideWords = besideNames - (kept ? keptPx : 0)
  const keyPx = SERIES_KEY_PX + SERIES_KEY_GAP_PX
  const keyed = !stacked && hasKeys(readings) && keyPx <= besideWords
  const empty = besideWords - (keyed ? keyPx : 0)
  return { size, figure, widths: { values, units, stats }, unitless, detailed, kept, keyed, empty }
}
