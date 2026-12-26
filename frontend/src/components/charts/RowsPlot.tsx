import { useId } from 'react'
import { reservedWidth } from '@/components/grid/forms/figure'
import { Value } from '@/components/grid/forms/Value'
import type { TrendForm } from '@/lib/dashboard/forms'
import { NOT_REPORTED } from '@/lib/format'
import { clockTicks } from './clock'
import { textWidth } from './labels'
import { INLINE_FIGURE_PX, rowsLayout, type RowNeeds } from './layout'
import { highest } from './line'
import { ClockMarks } from './marks'
import { acrossOf } from './paths'
import { readSeries } from './readout'
import { scaleOf } from './scale'
import { SeriesPlot, type Plotted } from './SeriesPlot'
import { TimePlot, type PlotProps } from './TimePlot'
import { useExcursion } from './useExcursion'

const VALUE_UNIT_SHARE = 0.5
const NAME_GAP_PX = 8

/** What the names and the values need beside the plots, whatever the values
 *  grow to. */
function rowNeeds(rows: readonly Plotted[]): RowNeeds {
  const value = ({ reading }: Plotted, size: number) =>
    reading.now.state === 'not-reported'
      ? textWidth(NOT_REPORTED)
      : reservedWidth(reading, size, VALUE_UNIT_SHARE)
  const name = ({ reading }: Plotted) => textWidth(reading.label)
  return {
    count: rows.length,
    inline: Math.max(...rows.map((row) => name(row) + NAME_GAP_PX + value(row, INLINE_FIGURE_PX))),
    value: (size) => Math.max(...rows.map((row) => value(row, size))),
  }
}

/** Small multiples: a row for each series, with its name, its value and a scale
 *  of its own, all on one clock. */
export function RowsPlot({
  form,
  rows,
  size,
  span,
  label,
}: PlotProps & { form: TrendForm; rows: readonly Plotted[] }) {
  const clip = useId()
  const { domain } = span
  const scales = rows.map(({ reading, data }) => {
    const { top, ticks } = scaleOf(highest(data, domain[0])?.value ?? 0, reading)
    // A row has room for the two ends of its scale, or for its limits.
    return { top, ticks: reading.limits ? ticks : ticks.filter(({ value }) => value !== top / 2) }
  })
  const layout = rowsLayout(
    size,
    rowNeeds(rows),
    Math.max(...scales.flatMap(({ ticks }) => ticks.map((tick) => textWidth(tick.label)))),
  )
  const { rowHeight, plot, names, numbers, under, figure } = layout
  const whole = { left: plot.left, right: plot.right, height: rowHeight * rows.length }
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
            <p className="truncate text-xs/[15px] text-ink-2">{reading.label}</p>
            <RowValue plotted={{ reading, data }} size={figure} />
          </div>
        </div>
      ))}
      <TimePlot
        label={label}
        size={size}
        span={span}
        plot={whole}
        crisp={form === 'columns'}
        readers={rows.map((row, i) => ({
          top: i * rowHeight + plot.top,
          height: plot.height,
          data: row.data,
          read: readSeries([row], scales[i].top, plot.height),
        }))}
      >
        {rows.map((row, i) =>
          row.reading.history === null ? null : (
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
                {minutes.map((t) => (
                  <path key={t} data-t={t} d={`M0.5 0V${plot.height}`} className="stroke-rule" />
                ))}
              </SeriesPlot>
            </g>
          ),
        )}
        <ClockMarks domain={domain} plot={whole} y={whole.height} />
      </TimePlot>
    </>
  )
}

function RowValue({ plotted: { reading, data }, size }: { plotted: Plotted; size: number }) {
  const { state } = useExcursion(reading, data)
  return <Value reading={reading} size={size} unitShare={VALUE_UNIT_SHARE} level={state?.level} />
}
