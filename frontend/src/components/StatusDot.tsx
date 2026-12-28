import type { ConnectionStatus } from '@/hooks/useMetrics'
import type { LimitState } from '@/lib/dashboard/limits'
import { version } from '../../package.json'
import { ConnectionWords } from './ConnectionBadge'
import { Button } from './ui/controls'
import { Popover } from './ui/Popover'
import { StateIcon } from './ui/StateIcon'

/** What the alarms of a page come to. */
export interface LimitsSummary {
  /** How many there are. */
  outside: number
  worst: LimitState['level'] | null
}

/**
 * How the dashboard is, beside the clock, and the same in words behind it. Green
 * only while values arrive and all of them are within their limits. Its shape
 * says the state too: a dot, a ring while nothing is known, or a state's icon.
 */
export function StatusDot({
  status,
  isStale,
  limits,
}: {
  status: ConnectionStatus
  /** Connected, and nothing has arrived for a while. */
  isStale: boolean
  /** Null before there are values to hold against the limits. */
  limits: LimitsSummary | null
}) {
  const lost = status === 'reconnecting' || isStale
  const known = lost ? null : limits
  const words = limitsWords(known)
  const level = lost ? 'critical' : known?.worst
  const now = lost
    ? status === 'connected'
      ? 'no new values'
      : 'connection lost'
    : [level, words.toLowerCase()].filter(Boolean).join(', ')

  return (
    <Popover
      label="Status"
      width={300}
      trigger={(props) => (
        <Button {...props} kind="quiet" square aria-label={`Status: ${now}`} className="size-7">
          {level ? (
            <StateIcon level={level} />
          ) : (
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              {known ? (
                <circle cx="8" cy="8" r="5" className="fill-ok" />
              ) : (
                <circle cx="8" cy="8" r="4.25" fill="none" strokeWidth="1.5" className="stroke-ink-2" />
              )}
            </svg>
          )}
        </Button>
      )}
    >
      {() => (
        <div className="flex flex-col gap-1.5">
          <p>{words} on this page</p>
          <p>{lost || status !== 'connected' ? <ConnectionWords status={status} /> : 'Connected'}</p>
          <p className="text-ink-2">Spark Dashboard {version}</p>
        </div>
      )}
    </Popover>
  )
}

function limitsWords(limits: LimitsSummary | null): string {
  if (!limits) return 'No current values'
  if (limits.outside === 0) return 'No limit exceeded'
  return limits.outside === 1
    ? '1 value outside its limits'
    : `${limits.outside} values outside their limits`
}
