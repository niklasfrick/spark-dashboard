import { useId } from 'react'
import { usePaint } from '@/hooks/usePaint'
import { paintStyle } from '@/lib/color/resolve'
import type { TrendForm } from '@/lib/dashboard/forms'
import { placeNames, textWidth } from './labels'
import { overlayLayout } from './layout'
import { highest, honestLine, roundingStep, sliceLength } from './line'
import { ClockMarks, Ground, Line, LineName, OnTime, ScaleNumbers } from './marks'
import { acrossOf, betweenPath } from './paths'
import { readSeries } from './readout'
import { labelsWidth, scaleOf, yOf } from './scale'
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
  const paintOf = usePaint()
  const { domain } = span
  const [{ unit, max }] = lines.map(({ reading }) => reading)
  const traits = {
    unit,
    max: lines.every(({ reading }) => reading.max === max) ? max : null,
    limits: null,
  }
  const scale = scaleOf(
    Math.max(...lines.map(({ data }) => highest(data, domain[0])?.value ?? 0)),
    traits,
  )
  const { plot, numbers, clock } = overlayLayout(
    size,
    labelsWidth(traits),
    Math.max(...lines.map(({ reading }) => textWidth(reading.label, true))),
  )
  const across = acrossOf(domain, plot.right - plot.left)
  const y = yOf(scale.top, plot.height)
  const drawn = lines
    .map(({ reading, data }, i) => ({
      id: reading.id,
      first: i === 0,
      style: paintStyle(paintOf(reading.color)),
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
      style={paintStyle(paintOf(lines[0].reading.color))}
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
        {form === 'area' && drawn[0]?.first && (
          // Under the first alone: washes over each other would read as a stack.
          <path
            d={betweenPath(drawn[0].runs, across, (v) => y(v.value), () => plot.height)}
            className="fill-(--c) opacity-30"
          />
        )}
        {drawn.map(({ id, first, style, runs }) => (
          <g key={id} style={style}>
            <Line runs={runs} across={across} y={y} first={first} />
          </g>
        )).reverse()}
      </OnTime>
      {numbers && (
        <>
          <ScaleNumbers plot={plot} y={y} ticks={scale.ticks} side="left" />
          {drawn.map(({ id, style, label }, i) => (
            <g key={id} style={style}>
              <LineName name={label} x={plot.right} end={ends[i]} y={names[i]} />
            </g>
          ))}
        </>
      )}
      {clock && <ClockMarks domain={domain} plot={plot} y={plot.height} />}
    </TimePlot>
  )
}
