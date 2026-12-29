import { textWidth } from '@/components/charts/labels'
import type { Excursion } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { COUNTS_PX, PLATE_PX } from '../panels/mode'
import { Value } from './Value'
import { levelOf, reservedWidth, scaleLabel, withFullTotals } from './figure'

/** The size of a total, and from its name to it. */
const FIGURE_PX = 14
const NAME_GAP_PX = 6
/** Between two totals. */
const COUNT_GAP_PX = 16

/** The room of a total at its longest, so the one after it stays put. */
const widthOf = (reading: SeriesReading) =>
  Math.ceil(textWidth(reading.label)) +
  NAME_GAP_PX +
  reservedWidth(reading, FIGURE_PX) +
  (reading.limits ? PLATE_PX : 0)

/** The totals a form has no place for, in one line under it. */
export function CountsLine({
  readings,
  width,
  outside,
}: {
  readings: readonly SeriesReading[]
  /** Of the line, in px. */
  width: number
  outside: readonly Excursion[]
}) {
  const shown = withFullTotals(
    readings,
    (longer) =>
      longer.reduce((sum, reading) => sum + widthOf(reading) + COUNT_GAP_PX, -COUNT_GAP_PX) <=
      width,
  )
  return (
    // What does not fit wraps out of sight rather than being cut in half, and
    // is there on hover.
    <dl
      title={shown.filter(({ quiet }) => !quiet).map(scaleLabel).join(', ')}
      className="flex shrink-0 flex-wrap content-start overflow-hidden"
      style={{ height: COUNTS_PX, columnGap: COUNT_GAP_PX }}
    >
      {shown.map((reading) => (
        <div
          key={reading.id}
          className="flex pt-2.5 whitespace-nowrap"
          style={{ height: COUNTS_PX, gap: NAME_GAP_PX, width: widthOf(reading) }}
        >
          {!reading.quiet && (
            <>
              {/* Two pixels lower it stands on the line of the figure. */}
              <dt className="mt-0.5 text-xs leading-none text-ink-2">{reading.label}</dt>
              <dd>
                <Value reading={reading} size={FIGURE_PX} level={levelOf(outside, reading)} />
              </dd>
            </>
          )}
        </div>
      ))}
    </dl>
  )
}
