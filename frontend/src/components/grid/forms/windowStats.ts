import { useMetricSeriesSet } from '@/hooks/useMetricsStore'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'

export interface WindowStats {
  low: number
  peak: number
  average: number
}

/** The low, peak and average of a reading's history in the window. Null where
 *  it keeps none, or none yet. */
export function useWindowStats({ history }: SeriesReading, window: TimeWindow): WindowStats | null {
  const [points = []] = useMetricSeriesSet(history === null ? [] : [history], window)
  if (points.length === 0) return null

  // A chart's points reach back past its window.
  const from = points[points.length - 1].timestamp - TIME_WINDOW_SECONDS[window] * 1000
  let [low, peak, sum, count] = [Infinity, -Infinity, 0, 0]
  for (const { timestamp, value } of points) {
    if (timestamp < from) continue
    low = Math.min(low, value)
    peak = Math.max(peak, value)
    sum += value
    count++
  }
  return { low, peak, average: sum / count }
}
