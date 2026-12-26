import { useConnectionLost } from '@/hooks/useConnectionLost'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { formatReading } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { TimeWindow } from '@/types/events'
import { CELL_MIN, cellGrid, panelDensity } from '../panels/mode'
import { Value } from './Value'
import { FIGURE_MIN_PX, figureThatFits, levelOf, type ValueFormProps } from './figure'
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
}: {
  reading: SeriesReading
  window: TimeWindow
  large: boolean
  average: boolean
}) {
  const lost = useConnectionLost()
  const stats = useWindowStats(reading, window)
  if (!stats) return null

  const entries = [
    ['Low', stats.low],
    ['Peak', stats.peak],
    ...(average ? [['Average', stats.average] as const] : []),
  ] as const
  return (
    <dl className={cn('flex tabular-nums', large ? 'gap-10' : average ? 'gap-6' : 'gap-3.5')}>
      {entries.map(([name, value]) => (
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
            {formatReading(value, reading.unit).value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function Figures({ readings, size, outside }: ValueFormProps) {
  const grid = cellGrid(readings.length, size, CELL_MIN.figure) ?? { columns: 1, rows: 1 }
  const width = size.width / grid.columns
  const height = size.height / grid.rows
  // One size for all of them: a larger figure would read as a larger value.
  const figure = Math.max(
    20,
    Math.min(
      ...readings.map((reading) => figureThatFits(reading, { width, height: height * 0.5 }, 0.36)),
    ),
  )
  return (
    <dl
      className="grid h-full"
      style={{ gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))` }}
    >
      {readings.map((reading) => (
        <div key={reading.id} className="flex min-w-0 flex-col justify-center gap-1 pr-2">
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
