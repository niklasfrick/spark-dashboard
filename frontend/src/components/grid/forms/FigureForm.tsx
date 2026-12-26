import { textWidth } from '@/components/charts/labels'
import { useConnectionLost } from '@/hooks/useConnectionLost'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { cn } from '@/lib/utils'
import type { TimeWindow } from '@/types/events'
import { CELL_MIN, cellGrid, panelDensity } from '../panels/mode'
import { Value } from './Value'
import { FIGURE_MIN_PX, figureThatFits, inUnitOf, levelOf, type ValueFormProps } from './figure'
import { useWindowStats } from './windowStats'

/** The low, peak and average under a figure, and the space over them. */
const STATS = { px: 36, gap: 0.06, minPanelHeight: 150, averageMinWidth: 260 }
const LARGE_STATS_PX = 48

/** One value read from far away, or a tile per reading. */
export function FigureForm(props: ValueFormProps) {
  const { readings, size, panel, window, outside } = props
  if (readings.length > 1) return <Figures {...props} />

  const [reading] = readings
  const large = panelDensity(panel) === 'large'
  const gap = Math.round(panel.height * STATS.gap)
  const stats =
    reading.history !== null && panel.height >= STATS.minPanelHeight
  const room = size.height - (stats ? (large ? LARGE_STATS_PX : STATS.px) + gap : 0)
  const figure = figureThatFits(
    reading,
    // Six pixels of a plate, above and below the digits.
    { width: size.width, height: Math.min(Math.max(FIGURE_MIN_PX, panel.height * 0.44), room - 6) },
    0.28,
  )
  return (
    <div className="flex h-full flex-col justify-center" style={{ gap }}>
      <Value
        reading={reading}
        size={figure}
        unitShare={0.28}
        level={levelOf(outside, reading)}
      />
      {stats && (
        <Stats
          reading={reading}
          window={window}
          large={large}
          average={panel.width >= STATS.averageMinWidth}
          room={size.width}
        />
      )}
    </div>
  )
}

function Stats({
  reading,
  window,
  large,
  average,
  room,
}: {
  reading: SeriesReading
  window: TimeWindow
  large: boolean
  average: boolean
  room: number
}) {
  const lost = useConnectionLost()
  const stats = useWindowStats(reading, window)
  if (!stats) return null

  const px = large ? 24 : 16
  const gap = large ? 40 : average ? 24 : 14
  const entry = (name: string, value: number) => ({ name, ...inUnitOf(reading, value) })
  type Entry = ReturnType<typeof entry>
  const wide = ({ value, unit }: Entry) =>
    (textWidth(value) * px) / 12 + textWidth(unit && ` ${unit}`)
  const [low, peak, mean] = [
    entry('Low', stats.low),
    entry('Peak', stats.peak),
    entry('Average', stats.average),
  ]
  // The peak is the one that stays where units leave no room for the others.
  const entries = [...(average ? [[low, peak, mean]] : []), [low, peak]].find(
    (some) => some.reduce((sum, one) => sum + wide(one) + gap, -gap) <= room,
  ) ?? [peak]
  return (
    <dl className="flex whitespace-nowrap tabular-nums" style={{ gap }}>
      {entries.map(({ name, value, unit }) => (
        <div key={name}>
          <dt className={cn('text-ink-2', large ? 'text-sm leading-5' : 'text-xs leading-[15px]')}>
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
      ))}
    </dl>
  )
}

/** Between two figures, so that the plate of one stays clear of the next. */
const CELL_GAP_PX = 12

function Figures({ readings, size, outside }: ValueFormProps) {
  const grid = cellGrid(readings.length, size, CELL_MIN.figure) ?? { columns: 1, rows: 1 }
  const width = size.width / grid.columns
  const height = size.height / grid.rows
  // One size for all of them: a larger figure would read as a larger value.
  const figure = Math.max(
    20,
    Math.min(
      ...readings.map((reading) => figureThatFits(reading, { width: width - CELL_GAP_PX, height: height * 0.5 }, 0.36)),
    ),
  )
  return (
    <dl
      className="grid h-full"
      style={{ gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))` }}
    >
      {readings.map((reading) => (
        <div key={reading.id} className="flex min-w-0 flex-col justify-center gap-1" style={{ paddingRight: CELL_GAP_PX }}>
          <dt className="truncate text-xs text-ink-2" title={reading.label}>
            <span>{reading.label}</span>
            {reading.detail && <span>, {reading.detail}</span>}
          </dt>
          <dd style={{ minHeight: figure }}>
            <Value reading={reading} size={figure} level={levelOf(outside, reading)} />
          </dd>
        </div>
      ))}
    </dl>
  )
}
