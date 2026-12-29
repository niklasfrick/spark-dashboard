import { textWidth } from '@/components/charts/labels'
import { useConnectionLost } from '@/hooks/useConnectionLost'
import { usePaint } from '@/hooks/usePaint'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { cn } from '@/lib/utils'
import type { TimeWindow } from '@/types/events'
import { FIGURE_CELL_GAP_PX, SERIES_KEY_GAP_PX, SERIES_KEY_PX } from '../panels/mode'
import { SeriesKey } from '../PanelHeader'
import { Value } from './Value'
import {
  changesUnit,
  hasKeys,
  inUnitOf,
  levelOf,
  longestDetail,
  longestText,
  type ValueFormProps,
} from './figure'
import { oneFigure, severalFigures } from './figureLayout'
import { useWindowStats } from './windowStats'

/** The panel width from which the average stands beside the low and the peak. */
const AVERAGE_MIN_WIDTH = 260

/** One value read from far away, or a tile per reading. */
export function FigureForm(props: ValueFormProps) {
  const { readings, size, panel, window, outside } = props
  if (readings.length > 1) return <Figures {...props} />

  const [reading] = readings
  const { figure, unitShare, large, gap, statsPx } = oneFigure(props)
  return (
    <div className="flex h-full flex-col justify-center" style={{ gap }}>
      <Value
        reading={reading}
        size={figure}
        unitShare={unitShare}
        level={levelOf(outside, reading)}
      />
      {statsPx > 0 && (
        <Stats
          reading={reading}
          window={window}
          large={large}
          average={panel.width >= AVERAGE_MIN_WIDTH}
          room={size.width}
          height={statsPx}
        />
      )}
    </div>
  )
}

const STAT = { Low: 'low', Peak: 'peak', Average: 'average' } as const
const SETS: (keyof typeof STAT)[][] = [['Low', 'Peak', 'Average'], ['Low', 'Peak'], ['Peak']]

function Stats({
  reading,
  window,
  large,
  average,
  room,
  height,
}: {
  reading: SeriesReading
  window: TimeWindow
  large: boolean
  average: boolean
  room: number
  height: number
}) {
  const lost = useConnectionLost()
  const stats = useWindowStats(reading, window)

  const gap = large ? 40 : average ? 24 : 14
  const longest = longestText(reading)
  const value =
    textWidth(longest.value, false, large ? 24 : 16) +
    (changesUnit(reading) ? textWidth(` ${longest.unit}`) : 0)
  const wide = (name: string) => Math.ceil(Math.max(value, textWidth(name, false, large ? 14 : 12)))
  // The peak is the one that stays where units leave no room for the others.
  const names =
    SETS.slice(average ? 0 : 1).find(
      (some) => some.reduce((sum, name) => sum + wide(name) + gap, -gap) <= room,
    ) ?? ['Peak']
  return (
    // As high without a history as with one, so the figure over it stays put.
    <dl
      className="flex whitespace-nowrap tabular-nums"
      style={{ gap, height }}
    >
      {stats &&
        names.map((name) => {
          const { value, unit } = inUnitOf(reading, stats[STAT[name]])
          return (
            <div key={name} style={{ width: wide(name) }}>
              <dt
                className={cn('text-ink-2', large ? 'text-sm leading-5' : 'text-xs leading-[15px]')}
              >
                {name}
              </dt>
              <dd
                className={cn(
                  large ? 'text-2xl leading-7' : 'text-base leading-5',
                  lost && 'text-ink-2',
                )}
              >
                {value}
                {unit && <span className="text-xs text-ink-2"> {unit}</span>}
              </dd>
            </div>
          )
        })}
    </dl>
  )
}

function Figures({ readings, size, outside }: ValueFormProps) {
  const paintOf = usePaint()
  const { columns, rows, width, figure, unitShare } = severalFigures({ readings, size })
  // The marks go before a name is cut short.
  const key = SERIES_KEY_PX + SERIES_KEY_GAP_PX
  const keyed =
    hasKeys(readings) && readings.every(({ label }) => key + textWidth(label) <= width)
  const detailed = ({ label, detail }: SeriesReading) =>
    detail !== null &&
    (keyed ? key : 0) + textWidth(`${label}, ${longestDetail(detail)}`) <= width
  return (
    <dl
      className="grid h-full"
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
      }}
    >
      {readings.map((reading) => (
        <div key={reading.id} className="flex min-w-0 flex-col justify-center gap-1" style={{ paddingRight: FIGURE_CELL_GAP_PX }}>
          {!reading.quiet && (
            <>
              <dt className="truncate text-xs text-ink-2">
                {keyed && (
                  <SeriesKey color={paintOf(reading.color).color} kind="part" className="mr-1.5 inline-block" />
                )}
                <span>{reading.label}</span>
                {detailed(reading) && <span>, {reading.detail}</span>}
              </dt>
              <dd>
                <Value
                  reading={reading}
                  size={figure}
                  unitShare={unitShare}
                  level={levelOf(outside, reading)}
                />
              </dd>
            </>
          )}
        </div>
      ))}
    </dl>
  )
}
