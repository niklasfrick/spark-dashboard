import type { ConnectionStatus } from '../hooks/useMetrics'

const statusConfig = {
  connected:    { dotClass: 'bg-green-500',  label: 'Connected',       pulse: false },
  reconnecting: { dotClass: 'bg-yellow-500', label: 'Reconnecting...', pulse: true },
  disconnected: { dotClass: 'bg-red-500',    label: 'Disconnected',    pulse: false },
} as const

function ConnectionDot({ status, className }: { status: ConnectionStatus; className: string }) {
  const { dotClass, pulse } = statusConfig[status]
  return (
    <span className={`w-2 h-2 rounded-full ${dotClass} ${pulse ? 'animate-pulse-dot' : ''} ${className}`} />
  )
}

/**
 * What is left of the badge on a control that hides it: nothing while connected,
 * otherwise a dot in the corner and the status in the control's accessible name.
 */
export function ConnectionAlert({ status }: { status: ConnectionStatus }) {
  if (status === 'connected') return null
  return (
    <>
      <ConnectionDot status={status} className="absolute right-1.5 top-2 ring-2 ring-[#08080a]" />
      <span className="sr-only">({statusConfig[status].label})</span>
    </>
  )
}

export function ConnectionBadge({ status, isStale }: { status: ConnectionStatus; isStale: boolean }) {
  const config = statusConfig[status]
  return (
    <div className="flex items-center gap-2 border border-white/[0.06] rounded-md px-2.5 py-1">
      <ConnectionDot status={status} className="inline-block" />
      <span className="text-sm text-zinc-400 font-normal">{config.label}</span>
      {isStale && status === 'connected' && (
        <span className="text-sm text-zinc-600">(stale)</span>
      )}
    </div>
  )
}
