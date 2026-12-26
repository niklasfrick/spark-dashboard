import { useId } from 'react'
import type { TrendForm } from '@/lib/dashboard/forms'
import { placeNames, textWidth } from './labels'
import { overlayLayout } from './layout'
import { highest, honestLine, roundingStep, sliceLength } from './line'
import { ClockMarks, Ground, Line, LineName, OnTime, ScaleNumbers } from './marks'
import { acrossOf, betweenPath } from './paths'
import { readSeries } from './readout'
import { scaleOf, yOf } from './scale'
import type { Plotted } from './SeriesPlot'
import { TimePlot, type PlotProps } from './TimePlot'

/** Up to three series of one unit over each other on one scale, each named at
 *  the end of its line. */
export function OverlayPlot({
  form,
  lines,
  size,
  span,
  label,
}: PlotProps & { form: TrendForm; lines: readonly Plotted[] }) {
  const clip = useId()
  const { domain } = span
  const [{ unit, max }] = lines.map(({ reading }) => reading)
  const scale = scaleOf(
    Math.max(...lines.map(({ data }) => highest(data, domain[0])?.value ?? 0)),
    { unit, max: lines.every(({ reading }) => reading.max === max) ? max : null, limits: null },
    lines.map(({ reading }) => reading.now),
  )
  const { plot, numbers, clock } = overlayLayout(
    size,
    Math.max(...scale.ticks.map((tick) => textWidth(tick.label))),
    Math.max(...lines.map(({ reading }) => textWidth(reading.label, true))),
  )
  const across = acrossOf(domain, plot.right - plot.left)
  const y = yOf(scale.top, plot.height)
  const drawn = lines
    .map(({ reading, data }, rank) => ({
      rank,
      label: reading.label,
      end: data.at(-1)?.value,
      runs: honestLine(data, roundingStep(unit, data), sliceLength(across.pxPerMs)),
    }))
    .filter((line) => line.end !== undefined)
  const ends = drawn.map(({ end }) => y(end ?? 0))
  const names = placeNames(ends, plot.height)

  return (
    <TimePlot
      label={label}
      size={size}
      span={span}
      plot={plot}
      readers={[
        {
          top: 0,
          height: plot.height,
          data: lines.find(({ data }) => data.length > 0)?.data ?? [],
          read: readSeries(lines, scale.top, plot.height),
        },
      ]}
    >
      <Ground plot={plot} y={y} scale={scale} limits={null} half={numbers} />
      <OnTime clip={clip} plot={plot}>
        {form === 'area' && drawn[0]?.rank === 0 && (
          // Under the first alone: washes over each other would read as a stack.
          <path
            d={betweenPath(drawn[0].runs, across, (v) => y(v.value), () => plot.height)}
            className="fill-mark opacity-30"
          />
        )}
        {drawn.map(({ rank, runs }) => (
          <Line key={rank} runs={runs} across={across} y={y} rank={rank} />
        )).reverse()}
      </OnTime>
      {numbers && (
        <>
          <ScaleNumbers plot={plot} y={y} ticks={scale.ticks} side="left" />
          {drawn.map(({ rank, label }, i) => (
            <LineName key={rank} rank={rank} name={label} x={plot.right} end={ends[i]} y={names[i]} />
          ))}
        </>
      )}
      {clock && <ClockMarks domain={domain} plot={plot} y={plot.height} />}
    </TimePlot>
  )
}
