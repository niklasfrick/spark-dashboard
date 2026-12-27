import type { ReactNode } from 'react'
import { usePaint } from '@/hooks/usePaint'
import { paintStyle } from '@/lib/color/resolve'
import type { TrendForm } from '@/lib/dashboard/forms'
import { beyondLimit } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import { sampleInterval } from '@/lib/samples'
import { binned, columnLength, type Bin } from './bins'
import { clockTime } from './clock'
import { snap } from './frame'
import { Glide } from './Glide'
import { NOTE_HEIGHT, placeNote, textWidth } from './labels'
import type { PlotBox } from './layout'
import { highest, honestLine, roundingStep, sliceLength, type Run } from './line'
import {
  Excess,
  Ground,
  Line,
  OnTime,
  Pointer,
  RunningExcess,
  ScaleNumbers,
  type Drawing,
} from './marks'
import { betweenPath, boxesPath } from './paths'
import { useReadingLine } from './readingLine'
import { writeValue } from './readout'
import { on, yOf, type Scale } from './scale'
import type { Track } from './track'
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
  const painted = usePaint()(reading.color)

  const runs =
    form === 'columns'
      ? []
      : honestLine(data, roundingStep(unit, data), sliceLength(across.pxPerMs))
  const line = form === 'columns' ? data.map(pointOf) : runs.flat()
  return (
    <g style={paintStyle(painted)}>
      <Ground plot={plot} y={y} scale={scale} limits={limits} half={numbers && !children} />
      {children}
      {form === 'columns' ? (
        <Columns
          data={data}
          plot={plot}
          y={y}
          scale={scale}
          across={across}
          limits={limits}
          since={since}
          end={domain[1]}
          clip={clip}
          least={numbers ? 11 : 6}
        />
      ) : (
        <OnTime clip={clip} plot={plot} scale={scale}>
          {form === 'area' && (
            <path
              d={betweenPath(runs, across, (v) => y(v.value), () => plot.height)}
              className="fill-(--c) opacity-30"
            />
          )}
          <Line runs={runs} across={across} y={y}>
            {limits && <Excess runs={runs} across={across} y={y} limits={limits} since={since} />}
          </Line>
        </OnTime>
      )}
      {numbers && <ScaleNumbers plot={plot} y={y} scale={scale} named={named} />}
      {value !== null && (
        <Pointer
          plot={plot}
          line={on(y, line.length > 0 ? line : [{ t: 0, value }])}
          state={state}
        />
      )}
      {note && runs.length > 0 && (
        <PeakNote reading={reading} data={data} runs={runs} plot={plot} y={y} domain={domain} solid={form === 'area'} />
      )}
    </g>
  )
}

const pointOf = ({ timestamp, value }: DataPoint) => ({ t: timestamp, value })

/** The mean of a slice of time as its readings come in. */
function filling(data: readonly DataPoint[], start: number, length: number): Track {
  const own = data.filter(({ timestamp }) => timestamp >= start && timestamp < start + length)
  let sum = 0
  return own.map(({ timestamp, value }, i) => ({ t: timestamp, value: (sum += value) / (i + 1) }))
}

/** Between two columns, and what a column split at a limit leaves of its
 *  ground there. */
const COLUMN_GAP_PX = 2
const SPLIT_PX = 1

function Columns({
  data,
  plot,
  y,
  scale,
  across,
  limits,
  since,
  end,
  clip,
  least,
}: Drawing & {
  data: readonly DataPoint[]
  scale: Scale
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
  // With the one after it: the axis gets there before the next render.
  const open = bins.filter(({ start }) => start + length > end)

  const boxes = (some: Bin[], top: (bin: Bin) => number, bottom: (bin: Bin) => number) =>
    boxesPath(some, length, COLUMN_GAP_PX, across, top, bottom)
  // A slice that read zero was read, so it is not left as empty as one that was
  // not.
  const height = ({ mean }: Bin) => Math.min(y(mean), plot.height - 1)
  const beyond = (limit: number) => closed.filter(({ mean }) => beyondLimit(mean, limit))
  const running = ({ start }: Bin) => since !== null && start + length > since
  /** What stands above the limit. */
  const excess = (some: Bin[], limit: number, split = 0) =>
    boxes(some, height, ({ mean }) => Math.max(y(mean), y(limit) - split))

  const beyondWarning = limits ? beyond(limits.warning) : []
  return (
    <>
      <OnTime clip={clip} plot={plot} scale={scale}>
        <path
          d={boxes(
            closed,
            (bin) => (limits ? Math.max(height(bin), y(limits.warning)) : height(bin)),
            () => plot.height,
          )}
          className="fill-(--c)"
        />
        {limits && (
          <>
            <path
              d={excess(beyondWarning.filter((bin) => !running(bin)), limits.warning, SPLIT_PX)}
              className="fill-(--c) opacity-75"
            />
            <RunningExcess
              d={excess(beyondWarning.filter(running), limits.warning, SPLIT_PX)}
            />
            <path
              d={excess(beyond(limits.critical).filter(running), limits.critical)}
              className="fill-crit"
            />
          </>
        )}
      </OnTime>
      {open.map(({ start }) => {
        // Still filling, so hollow, and of the time that has passed: as wide as
        // that, and as high as the mean of its readings until then.
        return (
          <Glide
            key={`${start} ${plot.height}`}
            along={[on(y, filling(data, start, length))]}
            place={(top) => {
              const at = snap(Math.min(top + 0.75, plot.height - 1))
              return `matrix(1,0,0,${plot.height - at},0,${at})`
            }}
          >
            <rect
              data-open={start}
              data-end={start + length}
              height={1}
              className="stroke-(--c)"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          </Glide>
        )
      })}
    </>
  )
}

/** The least plot with room for a note, and the age from which a peak is one:
 *  a newer reading is what the pointer already says. */
const NOTE_MIN = { width: 200, height: 80 }
const NOTE_AGE_MS = 12_000

const across = (x: number, y: number) => `translate(${snap(x)}px,${snap(y)}px)`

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
  const inRange = at && limits && at.y + NOTE_HEIGHT / 2 > y(limits.warning)
  // Held in by a side of the plot it stands still, and elsewhere goes with its
  // ring.
  const held = at !== null && (at.x <= plot.left + 2 || at.x >= plot.right - 2 - width)
  const words = at && (
    <Glide to={[held ? at.x : at.x - ring.x, at.y]} place={across}>
      <rect width={width} height={NOTE_HEIGHT} className={inRange ? 'fill-band' : 'fill-plot'} />
      <text x={width / 2} y={13} textAnchor="middle" className="fill-ink-2 text-xs tabular-nums">
        {text}
      </text>
    </Glide>
  )
  return (
    <g key={`${peak.timestamp} ${plot.height}`}>
      <g data-drift="">
        <g data-t={peak.timestamp}>
          <Glide to={[0, ring.y]} place={across}>
            <circle r={3.5} className="fill-plot stroke-ink" strokeWidth={1.5} />
          </Glide>
          {!held && words}
        </g>
      </g>
      {held && words}
    </g>
  )
}
