import { useId } from 'react'
import { usePaint } from '@/hooks/usePaint'
import { paintStyle } from '@/lib/color/resolve'
import type { TrendForm } from '@/lib/dashboard/forms'
import { namesBeside, textWidth } from './labels'
import { overlayLayout } from './layout'
import { highest, honestLine, roundingStep, sliceLength } from './line'
import { ClockMarks, Ground, Line, LineName, OnTime, ScaleNumbers } from './marks'
import { acrossOf, betweenPath } from './paths'
import { readSeries } from './readout'
import { labelsWidth, on, scaleOf, yOf } from './scale'
import type { Plotted } from './SeriesPlot'
import { TimePlot, type PlotProps } from './TimePlot'
import { settledSpan } from './useTimeAxis'

/** Up to three series of one unit over each other on one scale, each named at
 *  the end of its line where nothing else says which it is. */
export function OverlayPlot({
  form,
  lines,
  size,
  span: asked,
  label,
  named,
}: PlotProps & { form: TrendForm; lines: readonly Plotted[]; named: boolean }) {
  const clip = useId()
  const paintOf = usePaint()
  const [{ unit, max }] = lines.map(({ reading }) => reading)
  const traits = {
    unit,
    max: lines.every(({ reading }) => reading.max === max) ? max : null,
    limits: null,
  }
  const scale = scaleOf(
    Math.max(...lines.map(({ data }) => highest(data, asked.domain[0])?.value ?? 0)),
    traits,
  )
  const { plot, numbers, clock } = overlayLayout(
    size,
    labelsWidth(traits),
    named ? Math.max(...lines.map(({ reading }) => textWidth(reading.label, true))) : 0,
  )
  const read = lines.find(({ data }) => data.length > 0)?.data ?? []
  const span = settledSpan(asked, plot, read)
  const { domain } = span
  const across = acrossOf(domain, plot.right - plot.left)
  const y = yOf(scale.top, plot.height)
  const drawn = lines
    .map(({ reading, data }, i) => ({
      id: reading.id,
      first: i === 0,
      style: paintStyle(paintOf(reading.color)),
      label: reading.label,
      runs: honestLine(data, roundingStep(unit, data), sliceLength(across.pxPerMs)),
    }))
    .filter(({ runs }) => runs.length > 0)
  const tracks = drawn.map(({ runs }) => on(y, runs.flat()))
  const asides = namesBeside(tracks, plot.height)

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
          data: read,
          read: readSeries(lines, scale.top, plot.height),
        },
      ]}
    >
      <Ground plot={plot} y={y} scale={scale} limits={null} half={numbers} />
      <OnTime clip={clip} plot={plot} scale={scale}>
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
          <ScaleNumbers plot={plot} y={y} scale={scale} side="left" />
          {named && drawn.map(({ id, style, label }, i) => (
            <g key={`${id} ${plot.height}`} style={style}>
              <LineName
                name={label}
                x={plot.right}
                line={tracks[i]}
                aside={asides[i]}
              />
            </g>
          ))}
        </>
      )}
      {clock && <ClockMarks domain={domain} plot={plot} y={plot.height} />}
    </TimePlot>
  )
}
