import { textWidth } from '@/components/charts/labels'
import type { PanelForm } from '@/lib/dashboard/forms'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { PLATE_PX } from '../panels/mode'
import { figureFits, reservedWidth, type LayoutProps } from './figure'
import { oneFigure, severalFigures } from './figureLayout'
import { needs, plateOf, tableLayout } from './tableLayout'

/** The largest total a form keeps room for in full, the most digits first. */
const FULL_TOTALS = [999_999_999_999, 99_999_999_999, 9_999_999_999, 999_999_999]

type Readings = readonly SeriesReading[]

const isTotal = ({ unit }: SeriesReading) => unit === 'tokens'

/**
 * The readings, their token totals written in full where the form has the room:
 * 4.6M stands still for 100,000 tokens, 4,589,351 for none. `fits` is whether
 * the form holds all of these at their longest, so the room for a total is the
 * same whatever it reads.
 */
function withFullTotals(readings: Readings, fits: (longer: Readings) => boolean): Readings {
  for (const fullTo of FULL_TOTALS) {
    const longer = readings.map((reading) => (isTotal(reading) ? { ...reading, fullTo } : reading))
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

/** No figure gets smaller for a total in full. */
function figuresInFull(props: LayoutProps): Readings {
  const layoutOf = props.readings.length > 1 ? severalFigures : oneFigure
  const compact = layoutOf(props)
  return withFullTotals(props.readings, (longer) => {
    const { columns, width, figure, unitShare } = layoutOf({ ...props, readings: longer })
    return (
      columns === compact.columns &&
      figure === compact.figure &&
      longer.every((reading) => figureFits(reading, figure, width, unitShare))
    )
  })
}

/** A total takes the width that no column needs, so none goes for it. */
function tableInFull(props: LayoutProps): Readings {
  const { size: box } = props
  const { size, figure, widths, empty } = tableLayout(props)
  return withFullTotals(props.readings, (longer) =>
    size.name === 'stacked'
      ? longer.every((reading) => reservedWidth(reading, figure) + plateOf(reading) <= box.width)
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
