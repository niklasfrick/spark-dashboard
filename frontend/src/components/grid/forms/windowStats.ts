import { useMetricSeriesSet } from '@/hooks/useMetricsStore'
import type { SeriesReading } from '@/lib/dashboard/readings'
import type { TimeWindow } from '@/types/events'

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

  let [low, peak, sum] = [Infinity, -Infinity, 0]
  for (const { value } of points) {
    low = Math.min(low, value)
    peak = Math.max(peak, value)
    sum += value
  }
  return { low, peak, average: sum / points.length }
}
