import { textWidth } from '@/components/charts/labels'
import type { PanelForm } from '@/lib/dashboard/forms'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { PLATE_PX } from '../panels/mode'
import { FIGURE_MIN_PX, figureFits, reservedWidth, type LayoutProps } from './figure'
import { oneFigure, severalFigures } from './figureLayout'
import { needs, tableLayout } from './tableLayout'

/** What sets the size of a figure with a total in full. */
const NINE_DIGITS = 999_999_999
/** The largest total a form keeps room for in full, the most digits first. */
const FULL_TOTALS = [999_999_999_999, 99_999_999_999, 9_999_999_999, NINE_DIGITS]

type Readings = readonly SeriesReading[]

const isTotal = ({ unit }: SeriesReading) => unit === 'tokens'

const inFullTo = (readings: Readings, fullTo: number): Readings =>
  readings.map((reading) => (isTotal(reading) ? { ...reading, fullTo } : reading))

/**
 * The readings, their token totals written in full where the form has the room:
 * 4.6M stands still for 100,000 tokens, 4,589,351 for none. `fits` is whether
 * the form holds all of these at their longest, so the room for a total is the
 * same whatever it reads.
 */
function withFullTotals(readings: Readings, fits: (longer: Readings) => boolean): Readings {
  for (const fullTo of FULL_TOTALS) {
    const longer = inFullTo(readings, fullTo)
    if (fits(longer)) return longer
  }
  return readings
}

/** What a form draws, its token totals in full where its box can hold them. The
 *  form lays these out as it does the compact ones. */
export function valuesInFull(form: PanelForm, props: LayoutProps): Readings {
  if (form === 'figure') return figuresInFull(props)
  return form === 'table' ? tableInFull(props) : props.readings
}

/** Figures get smaller for a total in full, because only size is lost, and stay
 *  in their grid. Nine digits set that size: more of them have room only where
 *  they fit at it. */
function figuresInFull(props: LayoutProps): Readings {
  const layoutOf = props.readings.length > 1 ? severalFigures : oneFigure
  const compact = layoutOf(props)
  const nine = layoutOf({ ...props, readings: inFullTo(props.readings, NINE_DIGITS) })
  const least = Math.max(nine.figure, Math.min(FIGURE_MIN_PX, compact.figure))
  return withFullTotals(props.readings, (longer) => {
    const { columns, width, figure, unitShare } = layoutOf({ ...props, readings: longer })
    return (
      columns === compact.columns &&
      figure >= least &&
      longer.filter(isTotal).every((total) => figureFits(total, figure, width, unitShare))
    )
  })
}

/** A total takes the width that no column needs, so none goes for it. */
function tableInFull(props: LayoutProps): Readings {
  const { size, figure, widths, empty } = tableLayout(props)
  return withFullTotals(props.readings, (longer) =>
    size.name === 'stacked'
      ? longer.filter(isTotal).every((total) => reservedWidth(total, figure) <= props.size.width)
      : needs(longer, size).values <= widths.values + empty,
  )
}

/** The size of a total in the line under a form, and from its name to it. */
export const COUNT_PX = 14
export const COUNT_NAME_GAP_PX = 6
/** Between two totals. */
export const COUNT_GAP_PX = 16

/** The room of a total in that line at its longest, so the next one stays put. */
export const countWidth = (reading: SeriesReading) =>
  Math.ceil(textWidth(reading.label)) +
  COUNT_NAME_GAP_PX +
  reservedWidth(reading, COUNT_PX) +
  (reading.limits ? PLATE_PX : 0)

/** The totals under a form, in full where all of them fit its width. */
export function countsInFull(readings: Readings, width: number): Readings {
  return withFullTotals(
    readings,
    (longer) =>
      longer.reduce((sum, reading) => sum + countWidth(reading) + COUNT_GAP_PX, -COUNT_GAP_PX) <=
      width,
  )
}

/** Whether one of the panel's totals is short in what it draws, or not there. */
export const lacksFullTotal = (readings: Readings, drawn: Readings) =>
  readings.some(
    (reading) => isTotal(reading) && !drawn.some(({ id, fullTo }) => id === reading.id && fullTo),
  )
