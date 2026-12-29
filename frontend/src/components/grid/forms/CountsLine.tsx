import type { Excursion } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { COUNTS_PX } from '../panels/mode'
import { Value } from './Value'
import { levelOf, scaleLabel } from './figure'
import { COUNT_GAP_PX, COUNT_NAME_GAP_PX, COUNT_PX, countWidth } from './fullTotals'

/** The totals a form has no place for, in one line under it. */
export function CountsLine({
  readings,
  outside,
}: {
  readings: readonly SeriesReading[]
  outside: readonly Excursion[]
}) {
  return (
    // What does not fit wraps out of sight rather than being cut in half, and
    // is there on hover.
    <dl
      title={readings.filter(({ quiet }) => !quiet).map(scaleLabel).join(', ')}
      className="flex shrink-0 flex-wrap content-start overflow-hidden"
      style={{ height: COUNTS_PX, columnGap: COUNT_GAP_PX }}
    >
      {readings.map((reading) => (
        <div
          key={reading.id}
          className="flex pt-2.5 whitespace-nowrap"
          style={{ height: COUNTS_PX, gap: COUNT_NAME_GAP_PX, width: countWidth(reading) }}
        >
          {!reading.quiet && (
            <>
              {/* Two pixels lower it stands on the line of the figure. */}
              <dt className="mt-0.5 text-xs leading-none text-ink-2">{reading.label}</dt>
              <dd>
                <Value reading={reading} size={COUNT_PX} level={levelOf(outside, reading)} />
              </dd>
            </>
          )}
        </div>
      ))}
    </dl>
  )
}
