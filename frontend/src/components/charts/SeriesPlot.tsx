import type { ReactNode } from 'react'
import type { TrendForm } from '@/lib/dashboard/forms'
import { beyondLimit } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import { binned, columnLength, type Bin } from './bins'
import { clockTime } from './clock'
import { NOTE_HEIGHT, placeNote, textWidth } from './labels'
import type { PlotBox } from './layout'
import { highest, honestLine, roundingStep, sampleInterval, sliceLength, type Run } from './line'
import { Excess, Ground, Line, OnTime, Pointer, ScaleNumbers, type Drawing } from './marks'
import { betweenPath, boxesPath } from './paths'
import { useReadingLine } from './readingLine'
import { writeValue } from './readout'
import { yOf, type Scale } from './scale'
import { useExcursion } from './useExcursion'

/** A series and what is kept of it. */
export interface Plotted {
  reading: SeriesReading
  data: readonly DataPoint[]
}

/**
 * One series on its own scale: ground, limits, marks, numbers and pointer. The
 * whole of a plot of one series, and each row of a plot of several.
 */
export function SeriesPlot({
  form,
  plotted: { reading, data },
  scale,
  plot,
  drawing: { across, domain },
  clip,
  numbers,
  named = false,
  note = false,
  children,
}: {
  form: TrendForm
  plotted: Plotted
  scale: Scale
  plot: PlotBox
  drawing: Pick<Drawing, 'across'> & { domain: [number, number] }
  clip: string
  numbers: boolean
  named?: boolean
  /** Whether the peak is noted, where there is room. */
  note?: boolean
  /** What lies between the ground and the marks. */
  children?: ReactNode
}) {
  const { unit, limits } = reading
  const y = yOf(scale.top, plot.height)
  const { value, state, since } = useExcursion(reading, data)

  const runs =
    form === 'columns'
      ? []
      : honestLine(data, roundingStep(unit, data), sliceLength(across.pxPerMs))
  return (
    <>
      <Ground plot={plot} y={y} scale={scale} limits={limits} half={numbers && !children} />
      {children}
      {form === 'columns' ? (
        <Columns
          data={data}
          plot={plot}
          y={y}
          across={across}
          limits={limits}
          since={since}
          end={domain[1]}
          clip={clip}
          least={numbers ? 11 : 6}
        />
      ) : (
        <OnTime clip={clip} plot={plot}>
          {form === 'area' && (
            <path
              d={betweenPath(runs, across, (v) => y(v.value), () => plot.height)}
              className="fill-mark opacity-30"
            />
          )}
          <Line runs={runs} across={across} y={y}>
            {limits && <Excess runs={runs} across={across} y={y} limits={limits} since={since} />}
          </Line>
        </OnTime>
      )}
      {numbers && <ScaleNumbers plot={plot} y={y} ticks={scale.ticks} named={named} />}
      {value !== null && <Pointer plot={plot} y={y} value={value} state={state} />}
      {note && runs.length > 0 && (
        <PeakNote reading={reading} data={data} runs={runs} plot={plot} y={y} domain={domain} solid={form === 'area'} />
      )}
    </>
  )
}

/** Between two columns, and what a column split at a limit leaves of its
 *  ground there. */
const COLUMN_GAP_PX = 2
const SPLIT_PX = 1

function Columns({
  data,
  plot,
  y,
  across,
  limits,
  since,
  end,
  clip,
  least,
}: Drawing & {
  data: readonly DataPoint[]
  limits: SeriesReading['limits']
  since: number | null
  end: number
  clip: string
  /** The narrowest a column's share of the plot may be, in px. */
  least: number
}) {
  const length = columnLength(Math.max(least / across.pxPerMs, sampleInterval(data)))
  const bins = binned(data, length)
  const closed = bins.filter(({ start }) => start + length <= end)
  const open = bins.find(({ start }) => start <= end && end < start + length)

  const boxes = (some: Bin[], top: (bin: Bin) => number, bottom: (bin: Bin) => number) =>
    boxesPath(some, length, COLUMN_GAP_PX, across, top, bottom)
  const height = ({ mean }: Bin) => y(mean)
  const beyond = (limit: number) =>
    closed.filter(({ mean }) => beyondLimit(mean, limit, limits?.below))
  const running = ({ start }: Bin) => since !== null && start + length > since
  /** What stands above the limit. A column under a lower limit has nothing
   *  there, so that is all of it. */
  const excess = (some: Bin[], limit: number, split = 0) =>
    boxes(some, height, ({ mean }) =>
      limits?.below ? plot.height : Math.max(y(mean), y(limit) - split),
    )

  const beyondWarning = limits ? beyond(limits.warning) : []
  return (
    <>
      <OnTime clip={clip} plot={plot}>
        <g shapeRendering="crispEdges">
          <path
            d={boxes(
              closed,
              ({ mean }) => y(limits && !limits.below ? Math.min(mean, limits.warning) : mean),
              () => plot.height,
            )}
            className="fill-mark"
          />
          {limits && (
            <>
              <path
                d={excess(beyondWarning.filter((bin) => !running(bin)), limits.warning, SPLIT_PX)}
                className="fill-mark opacity-75"
              />
              <path
                d={excess(beyondWarning.filter(running), limits.warning, SPLIT_PX)}
                className="fill-warn"
              />
              <path
                d={excess(beyond(limits.critical).filter(running), limits.critical)}
                className="fill-crit"
              />
            </>
          )}
        </g>
      </OnTime>
      {open && (
        // Still filling, so hollow, and as wide as the time that has passed.
        <rect
          data-open={open.start}
          y={Math.min(y(open.mean) + 0.75, plot.height - 1)}
          height={Math.max(0, plot.height - y(open.mean) - 0.75)}
          className="stroke-mark"
          strokeWidth={1.5}
        />
      )}
    </>
  )
}

/** The least plot with room for a note, and the age from which a peak is one:
 *  a newer reading is what the pointer already says. */
const NOTE_MIN = { width: 200, height: 80 }
const NOTE_AGE_MS = 12_000

/** A ring on the highest reading, and what it was. The reading line has the
 *  plot to itself while it is up. */
function PeakNote({
  reading: { unit, limits },
  data,
  runs,
  plot,
  y,
  domain: [start, end],
  solid,
}: {
  reading: SeriesReading
  data: readonly DataPoint[]
  runs: readonly Run[]
  plot: PlotBox
  y: Drawing['y']
  domain: [number, number]
  /** The ground under the line is filled. */
  solid: boolean
}) {
  const line = useReadingLine(start)
  const peak = highest(data, start)
  const wide = plot.right - plot.left
  if (line || !peak || end - peak.timestamp < NOTE_AGE_MS) return null
  if (wide < NOTE_MIN.width || plot.height < NOTE_MIN.height) return null

  const x = (t: number) => plot.left + ((t - start) / (end - start)) * wide
  const ring = { x: x(peak.timestamp), y: y(peak.value) }
  const text = `Peak ${writeValue(peak.value, unit)} at ${clockTime(peak.timestamp)}`
  const width = textWidth(text) + 8
  const at = placeNote(
    ring,
    width,
    plot,
    runs.flat().map(({ t, lo, hi }) => ({ x: x(t), top: y(hi), bottom: y(lo) })),
    solid,
  )
  // The note covers a limit line it lies on, with the ground it stands on.
  const inRange =
    at && limits && at.y + NOTE_HEIGHT / 2 > y(limits.warning) !== (limits.below ?? false)
  return (
    <g data-t={peak.timestamp}>
      <circle cy={ring.y} r={3.5} className="fill-plot stroke-ink" strokeWidth={1.5} />
      {at && (
        <g transform={`translate(${at.x - ring.x},${at.y})`}>
          <rect width={width} height={NOTE_HEIGHT} className={inRange ? 'fill-band' : 'fill-plot'} />
          <text
            x={width / 2}
            y={13}
            textAnchor="middle"
            className="fill-ink-2 text-xs tabular-nums"
          >
            {text}
          </text>
        </g>
      )}
    </g>
  )
}
