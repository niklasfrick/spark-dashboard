import { useId } from 'react'
import { bandOf, binned, cellLength } from './bins'
import { HEAT_KEY_PX, heatLayout } from './layout'
import { sampleInterval } from './line'
import { ClockMarks, OnTime } from './marks'
import { acrossOf, boxesPath } from './paths'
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
  const { domain } = span
  const { plot, rowHeight, numbered, key, clock } = heatLayout(size, rows.length)
  const across = acrossOf(domain, plot.right - plot.left)
  const length = cellLength(
    Math.max(
      Math.min(CELL_MAX_PX, Math.max(CELL_MIN_PX, rowHeight * CELL_SHAPE)) / across.pxPerMs,
      sampleInterval(rows[0]?.data ?? []),
    ),
  )
  const gap = rowHeight > 2 ? 1 : 0

  /** The cells of each step, over all rows, as one shape. */
  const steps = STEP.map(() => '')
  rows.forEach(({ data }, row) => {
    const cells = binned(data, length)
    steps.forEach((drawn, step) => {
      steps[step] =
        drawn +
        boxesPath(
          cells.filter(({ mean }) => bandOf(mean, bands) === step + 1),
          length,
          1,
          across,
          () => row * rowHeight,
          () => (row + 1) * rowHeight - gap,
        )
    })
  })

  const keyHeight = Math.min(20, plot.height / STEP.length)
  const keyLeft = size.width - HEAT_KEY_PX + 12
  const full = rows[0]?.reading.max
  return (
    <TimePlot
      label={label}
      size={size}
      span={span}
      plot={plot}
      crisp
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
        <g shapeRendering="crispEdges">
          {steps.map((d, i) => (
            <path key={STEP[i]} d={d} className={STEP[i]} />
          ))}
        </g>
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
