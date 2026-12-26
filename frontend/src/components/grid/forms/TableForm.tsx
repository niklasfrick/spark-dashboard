import type { SeriesReading } from '@/lib/dashboard/readings'
import { formatReading } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { TimeWindow } from '@/types/events'
import { panelDensity } from '../panels/mode'
import { Value } from './Value'
import { levelOf, scaleLabel, type Level, type ValueFormProps } from './figure'
import { useWindowStats } from './windowStats'

const SIZE = {
  small: { row: 19, figure: 15, text: 'text-xs', head: 'text-xs' },
  regular: { row: 28, figure: 20, text: 'text-sm', head: 'text-xs' },
  large: { row: 40, figure: 28, text: 'text-base', head: 'text-sm' },
}

/** From this panel width the average and the peak fit beside "now". */
const STATS_FROM_PX = 260
/** Under this panel width a value and its unit leave its name no room. */
const UNITS_FROM_PX = 130

/** Exact values: one row per reading, with the average and the peak of the
 *  window where any of them has a history. */
export function TableForm({ readings, panel, window, outside }: ValueFormProps) {
  const density = panelDensity(panel)
  const small = density === 'small'
  const size = SIZE[small ? 'small' : density === 'large' ? 'large' : 'regular']
  const kept =
    !small && panel.width >= STATS_FROM_PX && readings.some(({ history }) => history !== null)
  return (
    // The plate of the first row's state reaches a little above it.
    <div className={cn('h-full overflow-y-auto', small && 'pt-0.5')}>
      <table className={cn('w-full border-collapse tabular-nums', size.text)}>
        <thead className={small ? 'sr-only' : cn('text-right text-ink-2', size.head)}>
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
        <tbody>
          {readings.map((reading) => (
            <Row
              key={reading.id}
              reading={reading}
              window={window}
              level={levelOf(outside, reading)}
              size={size}
              ruled={!small}
              kept={kept}
              units={panel.width >= UNITS_FROM_PX}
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
  ruled,
  kept,
  units,
}: {
  reading: SeriesReading
  window: TimeWindow
  level: Level
  size: (typeof SIZE)[keyof typeof SIZE]
  ruled: boolean
  kept: boolean
  units: boolean
}) {
  return (
    <tr
      title={units ? undefined : scaleLabel(reading)}
      className={cn('[&>td]:text-right', units ? '[&>td]:pl-3' : '[&>td]:max-w-[58px] [&>td]:pl-1.5', ruled && 'border-t border-rule')}
      style={{ height: size.row }}
    >
      {/* All the width the numbers leave, and no more than that. */}
      <th
        scope="row"
        title={reading.label}
        className="w-full max-w-0 truncate text-left font-normal"
      >
        <span>{reading.label}</span>
        {reading.detail && ruled && <span className="text-xs text-ink-2"> {reading.detail}</span>}
      </th>
      <td>
        <div className="flex justify-end">
          <Value reading={reading} size={size.figure} level={level} unitless={!units} />
        </div>
      </td>
      {kept && <Kept reading={reading} window={window} />}
    </tr>
  )
}

function Kept({ reading, window }: { reading: SeriesReading; window: TimeWindow }) {
  const stats = useWindowStats(reading, window)
  return [stats?.average, stats?.peak].map((value, i) => (
    <td key={i} className="whitespace-nowrap">
      {value !== undefined && inUnitOf(reading, value)}
    </td>
  ))
}

/** The number alone where it is in the unit "now" shows, and with its own where
 *  it scaled apart: a peak of 4.20 s beside 210 ms. */
function inUnitOf({ now, unit }: SeriesReading, value: number): string {
  const text = formatReading(value, unit)
  const shown = now.state === 'value' ? formatReading(now.value, unit).unit : null
  return text.unit === shown ? text.value : `${text.value} ${text.unit}`.trim()
}
