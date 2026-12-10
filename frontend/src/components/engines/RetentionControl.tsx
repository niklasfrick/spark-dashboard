import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ConfirmAction } from '@/components/ui/ConfirmAction'
import { useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import { formatEndpoint, formatRetainedSince, formatRetainedSinceFull } from '@/lib/format'
import { resetRetention, type RetentionTarget } from '@/lib/retention'

interface RetentionControlProps {
  /** The engine whose model's retention this shows and resets. */
  engine: RetentionTarget
  /** The engine's `retained_since`. An engine without one has nothing retained,
   *  and gets no control. */
  since: number
}

/**
 * Since when a model's retained figures count, and the reset that starts them
 * over (ADR-0005).
 */
export function RetentionControl({ engine, since }: RetentionControlProps) {
  const { open, setOpen, toggle, containerRef, popoverRef } =
    useDismissablePopover<HTMLButtonElement>()
  useAnchoredPosition(open, containerRef, popoverRef)
  const now = useLatestSnapshot()?.timestamp_ms ?? since * 1000
  const short = formatRetainedSince(since, now)
  const full = formatRetainedSinceFull(since)

  const close = () => {
    setOpen(false)
    containerRef.current?.focus()
  }

  return (
    <div className="shrink-0 inline-flex">
      <button
        ref={containerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
        aria-label={`Retained since ${short}`}
        title={`Retained since ${full}`}
        className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] leading-none transition-colors bg-white/[0.03] hover:bg-white/[0.06] border-white/[0.06] text-zinc-500 hover:text-zinc-300 focus:outline-none focus:ring-1 focus:ring-[#76B900]/60"
      >
        Since <span className="tabular-nums text-zinc-200">{short}</span>
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Retained figures"
            onKeyDown={(event) => {
              if (event.key === 'Escape') containerRef.current?.focus()
            }}
            style={{ position: 'fixed', width: '16rem' }}
            className="z-50 rounded-md border border-white/[0.08] bg-[#0d0d10]/95 backdrop-blur-sm shadow-xl p-3 text-[11px] text-zinc-200 flex flex-col gap-2"
          >
            <RetentionDialog
              key={`${engine.engine_type} ${engine.endpoint} ${engine.model?.name ?? ''}`}
              engine={engine}
              full={full}
              onReset={close}
            />
          </div>,
          document.body,
        )}
    </div>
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
  const [refused, setRefused] = useState<'read-only' | 'failed' | null>(null)
  const whose = `${engine.model?.name ?? 'the unnamed model'} on ${formatEndpoint(engine.endpoint)}`

  const reset = async () => {
    const outcome = await resetRetention(engine)
    if (outcome === 'reset') onReset()
    else setRefused(outcome)
  }

  return (
    <>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
        Retained figures
      </div>
      <p className="text-zinc-100">Counting since {full}</p>
      <p className="text-zinc-400 leading-snug">
        The totals, averages and latencies of {whose} count from then, across engine and dashboard
        restarts.
      </p>

      {refused && <RefusedNotice reason={refused} />}

      <ConfirmAction
        action="Reset retained figures"
        confirm="Reset figures"
        question={`Reset the retained figures of ${whose}? They restart from now, and the figures retained so far cannot be recovered.`}
        label="Confirm reset"
        disabled={refused === 'read-only'}
        autoFocus
        onConfirm={reset}
      />
    </>
  )
}

function RefusedNotice({ reason }: { reason: 'read-only' | 'failed' }) {
  const { title, detail, tone } =
    reason === 'read-only'
      ? {
          title: 'The dashboard is read-only.',
          detail:
            "The server's state directory is not writable, so the retained figures cannot be reset.",
          tone: 'border-amber-500/25 bg-amber-500/10 text-amber-200',
        }
      : {
          title: 'Resetting the retained figures failed.',
          detail: 'The server did not confirm that the reset was stored. Try again.',
          tone: 'border-red-500/25 bg-red-500/10 text-red-200',
        }

  return (
    <div role="alert" className={`rounded-md border px-2 py-1.5 leading-snug ${tone}`}>
      <span className="font-semibold">{title}</span> <span className="opacity-80">{detail}</span>
    </div>
  )
}
