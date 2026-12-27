import { useId } from 'react'
import { Value } from '@/components/grid/forms/Value'
import type { TrendForm } from '@/lib/dashboard/forms'
import { clockTicks } from './clock'
import { PLATE_LEAD_PX, VALUE_UNIT_SHARE, rowNeeds, rowsLayout } from './layout'
import { highest } from './line'
import { ClockMarks } from './marks'
import { acrossOf } from './paths'
import { readSeries } from './readout'
import { labelsWidth, scaleOf } from './scale'
import { SeriesPlot, type Plotted } from './SeriesPlot'
import { TimePlot, type PlotProps } from './TimePlot'
import { useExcursion } from './useExcursion'
import { settledSpan } from './useTimeAxis'

/** Small multiples: a row for each series, with its name, its value and a scale
 *  of its own, all on one clock. */
export function RowsPlot({
  form,
  rows,
  size,
  span: asked,
  label,
}: PlotProps & { form: TrendForm; rows: readonly Plotted[] }) {
  const clip = useId()
  const scales = rows.map(({ reading, data }) => {
    const scale = scaleOf(highest(data, asked.domain[0])?.value ?? 0, reading)
    // A row has room for the two ends of its scale, or for its limits.
    return reading.limits
      ? scale
      : { ...scale, ticks: scale.ticks.filter(({ value }) => value !== scale.top / 2) }
  })
  const needs = rowNeeds(rows.map(({ reading }) => reading))
  const layout = rowsLayout(
    size,
    needs,
    Math.max(...rows.map(({ reading }) => labelsWidth(reading))),
  )
  const { rowHeight, plot, names, numbers, under, figure } = layout
  const whole = { left: plot.left, right: plot.right, height: rowHeight * rows.length }
  /** A row that never has anything to draw has no plot and no scale, and says
   *  so. One that waits for a reading keeps both, for the line to come. */
  const isDrawn = ({ reading }: Plotted) => reading.now.state !== 'not-reported'
  // The clock stands under the last plot, unless words of the row below are there.
  const last = under ? rows.findLastIndex(isDrawn) : -1
  const clockAt = (last < 0 ? rows.length : last + 1) * rowHeight
  const read = rows.find(({ data }) => data.length > 0)?.data ?? []
  const span = form === 'columns' ? asked : settledSpan(asked, plot, read)
  const { domain } = span
  const across = acrossOf(domain, plot.right - plot.left)
  const minutes = clockTicks(domain, plot.right - plot.left)

  return (
    <>
      {rows.map(({ reading, data }, i) => (
        <div
          key={reading.id}
          className="absolute inset-x-0 flex items-center border-t border-rule"
          style={{ top: i * rowHeight, height: rowHeight }}
        >
          <div
            className={under ? '' : 'flex items-baseline justify-between gap-2'}
            style={{ width: names }}
          >
            <p className="shrink-0 truncate text-xs/[15px] text-ink-2">{reading.label}</p>
            {(under || isDrawn({ reading, data })) && (
              <div style={{ marginTop: under && needs.plated ? PLATE_LEAD_PX : 0 }}>
                <RowValue plotted={{ reading, data }} size={figure} />
              </div>
            )}
          </div>
          {!under && !isDrawn({ reading, data }) && (
            <div style={{ marginLeft: plot.left - names }}>
              <Value reading={reading} size={figure} />
            </div>
          )}
        </div>
      ))}
      <TimePlot
        label={label}
        size={size}
        span={span}
        plot={whole}
        readers={rows.map((row, i) => ({
          name: row.reading.label,
          top: i * rowHeight + plot.top,
          height: plot.height,
          data: isDrawn(row) ? row.data : [],
          read: readSeries([row], scales[i].top, plot.height),
        }))}
      >
        {rows.map((row, i) =>
          isDrawn(row) && (
            <g key={row.reading.id} transform={`translate(0,${i * rowHeight + plot.top})`}>
              <SeriesPlot
                form={form}
                plotted={row}
                scale={scales[i]}
                plot={plot}
                drawing={{ across, domain }}
                clip={`${clip}${i}`}
                numbers={numbers}
              >
                <g data-drift="">
                  {minutes.map((t) => (
                    <path key={t} data-t={t} d={`M0.5 0V${plot.height}`} className="stroke-rule" />
                  ))}
                </g>
              </SeriesPlot>
            </g>
          ),
        )}
        {rows.some(isDrawn) && <ClockMarks domain={domain} plot={whole} y={clockAt} />}
      </TimePlot>
    </>
  )
}

function RowValue({ plotted: { reading, data }, size }: { plotted: Plotted; size: number }) {
  const { state } = useExcursion(reading, data)
  return <Value reading={reading} size={size} unitShare={VALUE_UNIT_SHARE} level={state?.level} />
}
