import { useConnectionLost } from '@/hooks/useConnectionLost'
import { limitState, type LimitState } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import type { DataPoint } from '@/lib/metricsHistoryStore'

export interface Excursion {
  /** The current value. Null while there is none. */
  value: number | null
  state: LimitState | null
  /** When the value went beyond its warning limit, to stay there until now. */
  since: number | null
}

/** Whether a series is outside its limits now. Never with the connection lost:
 *  nothing is known about now. */
export function useExcursion(
  { now, limits }: SeriesReading,
  data: readonly DataPoint[],
): Excursion {
  const lost = useConnectionLost()
  const value = now.state === 'value' ? now.value : null
  const state = lost || !limits || value === null ? null : limitState(data, limits, value)
  // A critical state is younger than the excursion it is the worst of.
  const warning = state && { ...limits!, critical: limits!.below ? -Infinity : Infinity }
  return { value, state, since: warning && (limitState(data, warning)?.since ?? null) }
}
