/**
 * The one shared stand-in for `TrendPlot`, for a spec that asserts which series
 * a panel charts and over which window:
 *
 *   vi.mock('@/components/charts/TrendPlot', () => import('@/test/trendPlot'))
 *
 * Values live in attributes, not text, so a spec's text assertions only ever
 * match what the panels themselves render.
 */

import type { TrendPlotProps } from '@/components/charts/TrendPlot'
import { useMetricSeriesSet } from '@/hooks/useMetricsStore'
import { readingsFor } from '@/lib/dashboard/readings'

export function TrendPlot({ form, readings, window, label }: TrendPlotProps) {
  const drawn = readingsFor(form, readings).filter(({ history }) => history !== null)
  const series = useMetricSeriesSet(
    drawn.map(({ history }) => history!),
    window,
  )
  return (
    <div role="img" aria-label={label} data-testid="chart" data-form={form}>
      {drawn.map((reading, i) => (
        <div
          key={reading.id}
          data-testid={`chart-series-${reading.label}`}
          data-values={series[i].map(({ value }) => value).join(',')}
        />
      ))}
    </div>
  )
}
