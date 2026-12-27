import { useLayoutEffect } from 'react'
import { snap } from './frame'
import { Glide } from './Glide'
import type { PlotBox } from './layout'
import { releaseReadingLine, setReadingLine, useReadingLine } from './readingLine'
import { nearest, setTag, tagPieces, type ReadAt, type ReadValue } from './readout'
import type { DataPoint } from '@/lib/metricsHistoryStore'
import type { TimeAxis } from './useTimeAxis'

/** One plot the line runs through: a whole trend, or one of its rows. */
export interface Reader {
  /** Whose row it is, on a chart that has several. */
  name?: string
  /** The top of its plot. */
  top: number
  height: number
  /** The readings the line can stop at. */
  data: readonly DataPoint[]
  read: ReadAt
}

interface ReadingProps {
  chart: string
  axis: TimeAxis
  plot: PlotBox
  domain: [number, number]
  readers: readonly Reader[]
}

const TAG_GAP_PX = 7
const TAG_PADDING_PX = 6
const TAG_TOP_PX = 4
const TAG_HEIGHT_PX = 20
const TAG_LINE_PX = 15

/** The reading line on one chart, wherever on the page the operator reads. */
export function ReadingMarks({ chart, axis, plot, domain, readers }: ReadingProps) {
  const line = useReadingLine(domain[0])
  // It is drawn between two renders of the chart, which has not placed it.
  useLayoutEffect(() => axis.place())
  if (!line) return null

  const x = plot.left + ((line.at - domain[0]) / (domain[1] - domain[0])) * (plot.right - plot.left)
  return (
    <g data-drift="">
      <g data-t={line.at}>
        {readers.map(({ top, height, read }, row) => {
          const values = read(line.at)
          if (values.length === 0) return null
          const own = line.chart === chart && line.row === row
          return (
            <g key={row} transform={`translate(0,${top})`}>
              <path d={`M0.5 0V${height}`} className="stroke-ink" />
              {values.map(
                ({ y }, i) =>
                  y !== null && (
                    <Glide
                      key={`${line.at} ${i} ${height}`}
                      to={[y]}
                      place={(at) => `translate(0.5px,${snap(at)}px)`}
                    >
                      <circle r={4} className="fill-ink stroke-plot" strokeWidth={2} />
                    </Glide>
                  ),
              )}
              <Tag values={values} at={own ? line.at : null} x={x} plot={{ ...plot, height }} />
            </g>
          )
        })}
      </g>
    </g>
  )
}

/** The values at the line: right of it, or left where they would not fit, or
 *  over it where they fit on neither side. A plot too low for its tag has none,
 *  except under the pointer, where it may rise above the plot. */
function Tag({
  values,
  at,
  x,
  plot,
}: {
  values: readonly ReadValue[]
  at: number | null
  x: number
  plot: PlotBox
}) {
  const room = plot.right - plot.left - 2 * TAG_PADDING_PX
  const { words, width, lines } = setTag(tagPieces(values, at), room)
  const wide = width + 2 * TAG_PADDING_PX
  const high = TAG_HEIGHT_PX + (lines - 1) * TAG_LINE_PX
  const spare = plot.height - TAG_TOP_PX - high
  if (at === null && spare < 0) return null
  const left =
    x + TAG_GAP_PX + wide <= plot.right
      ? TAG_GAP_PX
      : x - TAG_GAP_PX - wide >= plot.left
        ? -TAG_GAP_PX - wide
        : Math.max(plot.left, plot.right - wide) - x
  return (
    <g transform={`translate(${left},${TAG_TOP_PX + Math.min(0, spare)})`}>
      <rect width={wide} height={high} rx={2} className="fill-ink" />
      {words.map(({ text, strong, x: start, line }, i) => (
        <text
          key={i}
          x={TAG_PADDING_PX + start}
          y={14 + line * TAG_LINE_PX}
          className={`fill-panel text-xs tabular-nums ${strong ? 'font-bold' : ''}`}
        >
          {text}
        </text>
      ))}
    </g>
  )
}

/** Of the window, what one press of an arrow key moves the line by. */
const KEY_STEP = 1 / 100

/**
 * What the operator holds the reading line by: the whole plot, under a pointer
 * or a finger, or with the arrow keys once it has the focus: along time, and up
 * and down between the rows of several series. It is a slider over time, which
 * is what tells a screen reader to pass the keys on and to say each reading.
 */
export function ReadingHandle({
  chart,
  axis,
  plot,
  domain,
  readers,
  label,
}: ReadingProps & { label: string }) {
  const line = useReadingLine(domain[0])
  // The row it is on goes when the panel shows fewer series.
  const own = line?.chart === chart && line.row < readers.length ? line : null

  // A series that is not reported has a row and nothing to read in it.
  const readable = readers.flatMap(({ data }, row) => (data.length > 0 ? row : []))

  const readNear = (t: number, row: number) => {
    const near = nearest(readers[row].data, t)
    if (near && near.timestamp >= axis.start()) setReadingLine({ at: near.timestamp, chart, row })
  }

  const onPointer = (event: React.PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const x = Math.min(box.width, Math.max(0, event.clientX - box.left))
    const y = event.clientY - box.top
    const row = readers.findIndex(({ top, height }) => y < top + height)
    readNear(axis.timeAt(plot.left + x), row === -1 ? readers.length - 1 : row)
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') releaseReadingLine(chart)
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    const down = readable.length > 1 && { ArrowUp: -1, ArrowDown: 1 }[event.key]
    if (!direction && !down) return
    event.preventDefault()
    const from = own?.at ?? domain[1]
    const row = own?.row ?? readable[0]
    if (row === undefined) return
    if (!direction) {
      readNear(from, own && down ? (readable[readable.indexOf(row) + down] ?? row) : row)
      return
    }
    const { data } = readers[row]
    const to = from + direction * (domain[1] - domain[0]) * KEY_STEP
    // A series slower than the step still moves on by one reading.
    const next =
      direction < 0
        ? data.findLast(({ timestamp }) => timestamp < from)
        : data.find(({ timestamp }) => timestamp > from)
    const near = nearest(data, to)
    readNear(near && near.timestamp !== from ? to : (next?.timestamp ?? from), row)
  }

  const minutes = (domain[1] - domain[0]) / 60_000
  return (
    <div
      role="slider"
      aria-roledescription="chart"
      tabIndex={0}
      aria-label={`Reading line, ${label}`}
      aria-description={readable.length > 1 ? 'Up and Down change the series' : undefined}
      // Minutes before now.
      aria-valuemin={-Math.ceil(minutes)}
      aria-valuemax={0}
      aria-valuenow={own ? Math.round((own.at - domain[1]) / 60_000) : 0}
      aria-valuetext={
        own
          ? [[readers[own.row].name], ...tagPieces(readers[own.row].read(own.at), own.at)]
              .flat()
              .filter(Boolean)
              .join(' ')
          : 'now'
      }
      className="absolute touch-pan-y select-none"
      style={{ left: plot.left, top: 0, width: plot.right - plot.left, height: plot.height }}
      onPointerDown={onPointer}
      onPointerMove={onPointer}
      onPointerLeave={() => releaseReadingLine(chart)}
      onPointerCancel={() => releaseReadingLine(chart)}
      onKeyDown={onKeyDown}
      onBlur={() => releaseReadingLine(chart)}
    />
  )
}
