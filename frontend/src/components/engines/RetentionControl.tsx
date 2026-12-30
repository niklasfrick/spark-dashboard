import { History } from 'lucide-react'
import { useState } from 'react'
import { ConfirmAction } from '@/components/ui/ConfirmAction'
import { Button } from '@/components/ui/controls'
import { Popover } from '@/components/ui/Popover'
import { useEngineNames } from '@/hooks/useEngineNames'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import { useSite } from '@/hooks/useSite'
import { formatRetainedSince, formatRetainedSinceFull } from '@/lib/format'
import { resetRetention, type RetentionTarget } from '@/lib/retention'

interface RetentionControlProps {
  /** The engine whose model's retention this shows and resets. */
  engine: RetentionTarget
  /** The engine's `retained_since`. An engine without one has nothing retained,
   *  and gets no control. */
  since: number
  /** An icon where the panel has no room for the date. */
  compact?: boolean
}

/**
 * Since when a model's retained figures count, and the reset that starts them
 * over (ADR-0005), where the server can be told which engine's.
 */
export function RetentionControl({ engine, since, compact = false }: RetentionControlProps) {
  const now = useLatestSnapshot()?.timestamp_ms ?? since * 1000
  const short = formatRetainedSince(since, now)
  const full = formatRetainedSinceFull(since)

  return (
    <Popover
      label="Retained figures"
      width={300}
      trigger={(props) => (
        <Button
          {...props}
          kind="quiet"
          square={compact}
          aria-label={`Retained since ${short}`}
          title={`Retained since ${full}`}
          className={compact ? '-mr-2' : '-mr-2 px-2 text-xs text-ink-2'}
        >
          {compact ? <History aria-hidden /> : `Since ${short}`}
        </Button>
      )}
    >
      {(close) => (
        <RetentionDialog
          key={`${engine.engine_type} ${engine.endpoint} ${engine.model?.name ?? ''}`}
          engine={engine}
          full={full}
          onReset={close}
        />
      )}
    </Popover>
  )
}

function RetentionDialog({
  engine,
  full,
  onReset,
}: {
  engine: RetentionTarget
  full: string
  onReset: () => void
}) {
  const { namesEndpoints } = useSite()
  const [refused, setRefused] = useState<'read-only' | 'failed' | null>(null)
  const address = useEngineNames().address(engine)
  const whose = [engine.model?.name ?? 'the unnamed model', address].filter(Boolean).join(' on ')

  const reset = async () => {
    const outcome = await resetRetention(engine)
    if (outcome === 'reset') onReset()
    else setRefused(outcome)
  }

  return (
    <div className="flex flex-col gap-2">
      <h2 className="font-bold">Counting since {full}</h2>
      <p className="text-ink-2">
        The totals, averages and latencies of {whose} count from then, across engine and dashboard
        restarts.
      </p>

      {refused && <RefusedNotice reason={refused} />}

      {namesEndpoints && (
        <ConfirmAction
          action="Reset retained figures"
          confirm="Reset figures"
          question={`Reset the retained figures of ${whose}? They restart from now, and the figures retained so far cannot be recovered.`}
          label="Confirm reset"
          disabled={refused === 'read-only'}
          autoFocus
          onConfirm={reset}
        />
      )}
    </div>
  )
}

function RefusedNotice({ reason }: { reason: 'read-only' | 'failed' }) {
  const { title, detail } =
    reason === 'read-only'
      ? {
          title: 'The dashboard is read-only.',
          detail:
            "The server's state directory is not writable, so the retained figures cannot be reset.",
        }
      : {
          title: 'Resetting the retained figures failed.',
          detail: 'The server did not confirm that the reset was stored. Try again.',
        }

  return (
    <p role="alert">
      <strong>{title}</strong> {detail}
    </p>
  )
}
