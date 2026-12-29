import { textWidth } from '@/components/charts/labels'
import { useConnectionLost } from '@/hooks/useConnectionLost'
import { usePaint } from '@/hooks/usePaint'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { cn } from '@/lib/utils'
import type { TimeWindow } from '@/types/events'
import {
  FIGURES_MIN_PX,
  FIGURE_CELL_GAP_PX,
  SERIES_KEY_GAP_PX,
  SERIES_KEY_PX,
  figureGrid,
  panelDensity,
} from '../panels/mode'
import { SeriesKey } from '../PanelHeader'
import { Value } from './Value'
import {
  FIGURE_MIN_PX,
  changesUnit,
  figureFits,
  figureThatFits,
  hasKeys,
  inUnitOf,
  levelOf,
  longestDetail,
  longestText,
  withFullTotals,
  type ValueFormProps,
} from './figure'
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
  const [shown] = withFullTotals([reading], ([longer]) =>
    figureFits(longer, figure, size.width, 0.28),
  )
  return (
    <div className="flex h-full flex-col justify-center" style={{ gap }}>
      <Value
        reading={shown}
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

const STAT = { Low: 'low', Peak: 'peak', Average: 'average' } as const
const SETS: (keyof typeof STAT)[][] = [['Low', 'Peak', 'Average'], ['Low', 'Peak'], ['Peak']]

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
      style={{ gap, height: large ? LARGE_STATS_PX : STATS.px }}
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
  const grid = figureGrid(readings, size) ?? { columns: 1, rows: 1 }
  const width = size.width / grid.columns - FIGURE_CELL_GAP_PX
  const height = size.height / grid.rows
  // One size for all of them: a larger figure would read as a larger value.
  const figure = Math.max(
    FIGURES_MIN_PX,
    Math.min(
      ...readings
        .filter(({ now }) => now.state !== 'not-reported')
        .map((reading) =>
          figureThatFits(reading, { width, height: height * 0.5 }, 0.36),
        ),
    ),
  )
  const shown = withFullTotals(readings, (longer) =>
    longer.every((reading) => figureFits(reading, figure, width, 0.36)),
  )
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
        gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${grid.rows}, minmax(0, 1fr))`,
      }}
    >
      {shown.map((reading) => (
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
                <Value reading={reading} size={figure} level={levelOf(outside, reading)} />
              </dd>
            </>
          )}
        </div>
      ))}
    </dl>
  )
}
