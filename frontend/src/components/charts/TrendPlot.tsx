import type { ElementSize } from '@/hooks/useElementSize'
import { useMetricSeriesSet } from '@/hooks/useMetricsStore'
import type { TrendForm } from '@/lib/dashboard/forms'
import { overlaid, readingsFor, type SeriesReading } from '@/lib/dashboard/readings'
import type { TimeWindow } from '@/types/events'
import { HeatPlot } from './HeatPlot'
import { OverlayPlot } from './OverlayPlot'
import { RowsPlot } from './RowsPlot'
import type { Plotted } from './SeriesPlot'
import { SinglePlot } from './SinglePlot'
import { StackPlot } from './StackPlot'
import { useTimeSpan } from './useTimeAxis'

export interface TrendPlotProps {
  form: TrendForm
  /** The panel's shown series. The form draws those it can. */
  readings: readonly SeriesReading[]
  window: TimeWindow
  /** The box to fill, in px. Nothing is drawn in one of no size. */
  size: ElementSize
  /** The full scale the parts of a stack are read against. */
  whole: number | null
  /** The values a heatmap's steps are cut at. */
  bands?: readonly number[]
  /** The chart in words: the metric, the window and the current value. */
  label: string
  /** Whether lines over each other have their names at their ends. */
  named?: boolean
}

const FIFTHS = [20, 40, 60, 80]

/**
 * A panel's series over time: the body of every form with a time axis. One
 * series, or up to three over each other, fill one plot; others get a row each,
 * all on one clock.
 */
export function TrendPlot({
  form,
  readings,
  window,
  size,
  whole,
  bands = FIFTHS,
  label,
  named = true,
}: TrendPlotProps) {
  const drawn = readingsFor(form, readings)
  const headline = readings.find((reading) => reading.headline && reading.charted)
  const asked = form === 'stacked' && headline ? [...drawn, headline] : drawn
  const keys = asked.flatMap(({ history }) => history ?? [])
  const series = useMetricSeriesSet(keys, window)
  const span = useTimeSpan(series, window)

  const kept = new Map(keys.map((key, i) => [key, series[i]]))
  const plot = (reading: SeriesReading): Plotted => ({
    reading,
    data: (reading.history !== null && kept.get(reading.history)) || [],
  })
  const plotted = drawn.map(plot)
  const shared = { size, span, label }

  if (size.width < 1 || size.height < 1 || drawn.length === 0) {
    return <div role="img" aria-label={label} />
  }
  return (
    <div className="relative" style={{ width: size.width, height: size.height }}>
      {form === 'heatmap' ? (
        <HeatPlot {...shared} rows={plotted} bands={bands} />
      ) : form === 'stacked' ? (
        <StackPlot
          {...shared}
          parts={plotted}
          headline={headline ? plot(headline) : null}
          whole={whole}
        />
      ) : !overlaid(form, drawn) ? (
        <RowsPlot {...shared} form={form} rows={plotted} />
      ) : plotted.length === 1 ? (
        <SinglePlot {...shared} form={form} plotted={plotted[0]} />
      ) : (
        <OverlayPlot {...shared} form={form} lines={plotted} named={named} />
      )}
    </div>
  )
}
