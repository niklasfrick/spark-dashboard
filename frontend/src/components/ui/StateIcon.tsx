import type { LimitState } from '@/lib/dashboard/limits'

/**
 * The shape of a state: a triangle for a warning, an octagon for critical. It
 * carries its own fill and ink, so it reads on any ground, and the two differ
 * without colour. The words beside it say the rest.
 */
export function StateIcon({ level }: { level: LimitState['level'] }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" className="shrink-0">
      {level === 'critical' ? (
        <>
          <path d="M5 1h6l4 4v6l-4 4H5l-4-4V5z" className="fill-crit stroke-on-crit" />
          <path
            d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8"
            className="stroke-on-crit"
            strokeWidth="1.8"
          />
        </>
      ) : (
        <>
          <path d="M8 1.2 15.2 14.5H.8z" className="fill-warn stroke-on-warn" />
          <path d="M8 5.6v4.2M8 11.2v1.5" className="stroke-on-warn" strokeWidth="1.6" />
        </>
      )}
    </svg>
  )
}
