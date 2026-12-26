import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import { formatClock } from '@/lib/format'

/** The time of the values on screen, so it stops when they do. */
export function Clock() {
  const at = useLatestSnapshot()?.timestamp_ms
  if (at === undefined) return null
  return <time dateTime={new Date(at).toISOString()}>{formatClock(at)}</time>
}
