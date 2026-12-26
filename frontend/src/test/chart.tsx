/**
 * The one shared stand-in for `TimeSeriesChart` in jsdom, which measures every
 * box as 0×0 and so gives the real chart nothing to draw in. A spec mocks the
 * module with this file and asserts the series a panel asked for:
 *
 *   vi.mock('@/components/charts/TimeSeriesChart', () => import('@/test/chart'))
 *
 * Values live in attributes, not text, so a spec's text assertions only ever
 * match what the panels themselves render.
 */

interface Point {
  value: number
}

interface ChartProps {
  data?: Point[]
  series?: Array<{ label: string; data: Point[] }>
}

export function TimeSeriesChart({ data, series }: ChartProps) {
  return (
    <div data-testid="chart" data-values={data && values(data)}>
      {series?.map((s) => (
        <div key={s.label} data-testid={`chart-series-${s.label}`} data-values={values(s.data)} />
      ))}
    </div>
  )
}

function values(points: Point[]): string {
  return points.map((point) => point.value).join(',')
}
