import { textWidth } from '@/components/charts/labels'
import type { Excursion } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { COUNTS_PX, PLATE_PX } from '../panels/mode'
import { Value } from './Value'
import { levelOf, reservedWidth, scaleLabel } from './figure'

/** The size of a total, and from its name to it. */
const FIGURE_PX = 14
const NAME_GAP_PX = 6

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
      className="flex shrink-0 flex-wrap content-start gap-x-4 overflow-hidden"
      style={{ height: COUNTS_PX }}
    >
      {readings.map((reading) => (
        <div
          key={reading.id}
          className="flex pt-2.5 whitespace-nowrap"
          style={{
            height: COUNTS_PX,
            gap: NAME_GAP_PX,
            // The room of its longest value, so the one after it stays put.
            width:
              Math.ceil(textWidth(reading.label)) +
              NAME_GAP_PX +
              reservedWidth(reading, FIGURE_PX) +
              (reading.limits ? PLATE_PX : 0),
          }}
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
