import type { Excursion } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { COUNTS_PX } from '../panels/mode'
import { Value } from './Value'
import { levelOf } from './figure'

/** The totals a form has no place for, in one line under it. */
export function CountsLine({
  readings,
  outside,
}: {
  readings: readonly SeriesReading[]
  outside: readonly Excursion[]
}) {
  return (
    // What does not fit wraps out of sight rather than being cut in half.
    <dl
      className="flex shrink-0 flex-wrap content-start gap-x-4 overflow-hidden"
      style={{ height: COUNTS_PX }}
    >
      {readings.map((reading) => (
        <div
          key={reading.id}
          className="flex items-baseline gap-1.5 pt-2.5 whitespace-nowrap"
          style={{ height: COUNTS_PX }}
        >
          <dt className="text-xs leading-none text-ink-2">{reading.label}</dt>
          <dd>
            <Value reading={reading} size={14} level={levelOf(outside, reading)} />
          </dd>
        </div>
      ))}
    </dl>
  )
}
