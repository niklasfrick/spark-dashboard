import { memo, useId } from 'react'
import { useColors } from '@/hooks/useColors'
import { usePaint } from '@/hooks/usePaint'
import { heatStyle } from '@/lib/color/resolve'
import { sampleInterval } from '@/lib/samples'
import { bandOf, cellLength, meanWithin } from './bins'
import { HEAT_KEY_PX, heatLayout } from './layout'
import { ClockMarks, OnTime } from './marks'
import { acrossOf, boxesPath, type Across } from './paths'
import { readingAt } from './readout'
import type { Plotted } from './SeriesPlot'
import { TimePlot, type PlotProps } from './TimePlot'

const STEP = ['fill-heat-1', 'fill-heat-2', 'fill-heat-3', 'fill-heat-4', 'fill-heat-5']
/** A cell is not much narrower than high, within these widths. */
const CELL_SHAPE = 0.8
const CELL_MIN_PX = 6
const CELL_MAX_PX = 24
const WORDS = 'fill-ink-2 text-xs tabular-nums'

/** Many alike things: a row each, and a cell per slice of time. */
export function HeatPlot({
  rows,
  bands,
  size,
  span,
  label,
}: PlotProps & { rows: readonly Plotted[]; bands: readonly number[] }) {
  const clip = useId()
  const { theme } = useColors()
  const { color } = usePaint()(rows[0].reading.color)
  const { domain } = span
  const { plot, rowHeight, numbered, key, clock } = heatLayout(size, rows.length)
  const across = acrossOf(domain, plot.right - plot.left)
  const length = cellLength(
    Math.max(
      Math.min(CELL_MAX_PX, Math.max(CELL_MIN_PX, rowHeight * CELL_SHAPE)) / across.pxPerMs,
      sampleInterval(rows[0]?.data ?? []),
    ),
  )
  const sliceOf = (t: number) => Math.floor(t / length) * length
  const oldest = Math.min(...rows.flatMap(({ data }) => data[0]?.timestamp ?? []))
  // Past the end of the axis, or a slice would come into view with a jump.
  const newest = Math.max(...rows.flatMap(({ data }) => data.at(-1)?.timestamp ?? []))
  const slices: number[] = []
  for (let start = sliceOf(oldest); start <= newest; start += length) slices.push(start)
  const drawn = rows.map(({ reading }) => reading.history).join()

  const keyHeight = Math.min(20, plot.height / STEP.length)
  const keyLeft = size.width - HEAT_KEY_PX + 12
  const full = rows[0]?.reading.max
  return (
    <TimePlot
      label={label}
      size={size}
      span={span}
      plot={plot}
      style={heatStyle(theme, color)}
      readers={[
        {
          top: 0,
          height: plot.height,
          data: rows[0]?.data ?? [],
          // As many readings as rows are too many to say: the highest speaks.
          read: (t) => {
            const read = rows.flatMap(({ reading, data }) => {
              const at = readingAt(data, t)
              return at ? [{ label: reading.label, value: at.value, unit: reading.unit, y: null }] : []
            })
            return read.sort((a, b) => b.value - a.value).slice(0, 1)
          },
        },
      ]}
    >
      <OnTime clip={clip} plot={plot}>
        {slices.map((start) => (
          <Slice
            key={start}
            start={start}
            length={length}
            closed={start + length <= domain[1]}
            rows={rows}
            drawn={drawn}
            rowHeight={rowHeight}
            bands={bands}
            origin={across.origin}
            pxPerMs={roughly(across.pxPerMs)}
          />
        ))}
      </OnTime>
      {numbered > 0 &&
        rows.map(
          ({ reading }, i) =>
            i % numbered === 0 && (
              <text
                key={reading.id}
                x={plot.left - 5}
                y={(i + 0.5) * rowHeight + 4}
                textAnchor="end"
                className={WORDS}
              >
                {/* "Core 12" as its number: the panel says what they are. */}
                {reading.label.match(/\d+$/)?.[0] ?? reading.label}
              </text>
            ),
        )}
      {key && (
        <>
          {STEP.map((fill, i) => (
            <rect
              key={fill}
              x={keyLeft}
              y={(STEP.length - 1 - i) * keyHeight}
              width={10}
              height={keyHeight - 1}
              className={fill}
            />
          ))}
          <text x={keyLeft + 14} y={10} className={WORDS}>
            {full}
          </text>
          <text x={keyLeft + 14} y={STEP.length * keyHeight - 1} className={WORDS}>
            0
          </text>
        </>
      )}
      {clock && <ClockMarks domain={domain} plot={plot} y={plot.height} />}
    </TimePlot>
  )
}

interface SliceProps extends Across {
  start: number
  length: number
  /** Its time is over, so no reading will be added to it. */
  closed: boolean
  rows: readonly Plotted[]
  /** Which series the rows are of. */
  drawn: string
  rowHeight: number
  bands: readonly number[]
}

/** One slice of time over all rows, the cells of each step as one shape. Once it
 *  is closed it is drawn a last time: a heatmap of 128 cores has twelve thousand
 *  cells, and each sample changes 128 of them. */
const Slice = memo(function Slice({
  start,
  length,
  rows,
  rowHeight,
  bands,
  origin,
  pxPerMs,
}: SliceProps) {
  const gap = rowHeight > 2 ? 1 : 0
  const steps = STEP.map(() => '')
  rows.forEach(({ data }, row) => {
    const mean = meanWithin(data, start, length)
    if (mean === null) return
    steps[bandOf(mean, bands) - 1] += boxesPath(
      [{ start, mean }],
      length,
      1,
      { origin, pxPerMs },
      () => row * rowHeight,
      () => (row + 1) * rowHeight - gap,
    )
  })
  return steps.map((d, i) => d && <path key={STEP[i]} d={d} className={STEP[i]} />)
}, sameSlice)

/** Everything but the readings, which are new with every sample and of which a
 *  closed slice has all it will get. */
function sameSlice(before: SliceProps, after: SliceProps): boolean {
  return (
    before.closed &&
    after.closed &&
    (['length', 'drawn', 'rowHeight', 'bands', 'origin', 'pxPerMs'] as const).every(
      (name) => before[name] === after[name],
    )
  )
}

/** To within a twentieth. The gap between two cells hangs on it, and while the
 *  axis still widens it changes with every sample. */
const roughly = (pxPerMs: number) => 2 ** (Math.round(Math.log2(pxPerMs) * 7) / 7)
