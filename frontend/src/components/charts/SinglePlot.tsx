import { useId } from 'react'
import type { TrendForm } from '@/lib/dashboard/forms'
import { textWidth } from './labels'
import { namesLimits, plotLayout } from './layout'
import { highest } from './line'
import { ClockMarks } from './marks'
import { acrossOf } from './paths'
import { readSeries } from './readout'
import { scaleOf, tickLabel } from './scale'
import { SeriesPlot, type Plotted } from './SeriesPlot'
import { TimePlot, type PlotProps } from './TimePlot'

/** One series in the whole box: a line, an area or columns. */
export function SinglePlot({
  form,
  plotted,
  size,
  span,
  label,
}: PlotProps & { form: TrendForm; plotted: Plotted }) {
  const clip = useId()
  const { reading, data } = plotted
  const { domain } = span
  const scale = scaleOf(highest(data, domain[0])?.value ?? 0, reading, [reading.now])
  const named = namesLimits(size)
  const { plot, numbers, clock } = plotLayout(
    size,
    Math.max(...scale.ticks.map((tick) => textWidth(tickLabel(tick, named)))),
  )
  const across = acrossOf(domain, plot.right - plot.left)
  return (
    <TimePlot
      label={label}
      size={size}
      span={span}
      plot={plot}
      crisp={form === 'columns'}
      readers={[
        { top: 0, height: plot.height, data, read: readSeries([plotted], scale.top, plot.height) },
      ]}
    >
      <SeriesPlot
        form={form}
        plotted={plotted}
        scale={scale}
        plot={plot}
        drawing={{ across, domain }}
        clip={clip}
        numbers={numbers}
        named={named}
        note
      />
      {clock && <ClockMarks domain={domain} plot={plot} y={plot.height} />}
    </TimePlot>
  )
}
