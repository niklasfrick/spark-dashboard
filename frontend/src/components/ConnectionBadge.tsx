import type { ConnectionStatus } from '@/hooks/useMetrics'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import { formatClock } from '@/lib/format'
import { StateIcon } from './ui/StateIcon'

/**
 * Says that the values on screen are not from now, and which moment they are
 * from. Nothing while they arrive. A lost connection is the one thing besides a
 * limit that gets a colour, because nothing is known about the limits then.
 */
export function ConnectionBadge({
  status,
  isStale,
}: {
  status: ConnectionStatus
  /** Connected, and nothing has arrived for a while. */
  isStale: boolean
}) {
  if (status === 'connected' && !isStale) return null
  return <Lost status={status} />
}

function Lost({ status }: { status: ConnectionStatus }) {
  const last = useLatestSnapshot()?.timestamp_ms
  if (status === 'disconnected') return <p className="text-ink-2">Connecting.</p>

  return (
    <p
      role="alert"
      className="flex min-h-7 min-w-0 items-center gap-1.5 rounded-sm plate-crit px-2 py-1 phone:min-h-11 phone:w-full phone:px-3"
    >
      <StateIcon level="critical" />
      <span className="truncate phone:whitespace-normal">
        {status === 'connected'
          ? `No new values since ${last === undefined ? 'the page opened' : formatClock(last)}.`
          : last === undefined
            ? 'Connection lost. Reconnecting.'
            : `Connection lost. Values are from ${formatClock(last)}. Reconnecting.`}
      </span>
    </p>
  )
}
