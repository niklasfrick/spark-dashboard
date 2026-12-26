import type { ReactNode } from 'react'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { ConnectionBadge } from './ConnectionBadge'
import { SINGLE_COLUMN_BREAKPOINT } from './grid/breakpoint'
import { MobileMenu } from './MobileMenu'
import type { ConnectionStatus } from '@/hooks/useMetrics'

/**
 * The product masthead: title, page navigation, and connection badge.
 *
 * The page tabs sit *between* the title and the badge rather than replacing
 * either: the header's existing identity is what tells an operator at a glance
 * which tool they are looking at, and the rework preserves it. `pages` is a slot
 * rather than a prop the header renders itself, so the masthead stays free of
 * the configuration — it draws the same on the frame that has no document yet.
 *
 * On a screen as narrow as the stacked column, everything but the title moves
 * into the `MobileMenu`. That is a choice of what to render rather than a
 * `hidden` class on each half, so there is only ever one page list and one New
 * page dialog.
 */
export function AppHeader({
  status,
  isStale,
  pages,
}: {
  status: ConnectionStatus
  isStale: boolean
  /** Given a way to close the menu when the page list is in it. */
  pages?: (closeMenu?: () => void) => ReactNode
}) {
  const narrow = useMediaQuery(`(max-width: ${SINGLE_COLUMN_BREAKPOINT}px)`)

  return (
    // Above the page while narrow, so the open menu covers the panels below it.
    // The dialogs in the body are z-50 and stay on top.
    <header className={`${narrow ? 'relative z-40 ' : ''}shrink-0 border-b border-white/[0.04] px-4 py-1.5 flex items-center gap-3`}>
      <h1
        className="shrink-0 text-xl font-semibold text-zinc-100 tracking-tight"
        style={{ fontFamily: 'Inter, sans-serif' }}
      >
        <span className="text-[#76B900]">Spark</span>{' '}
        <span className="text-zinc-500 font-normal">Dashboard</span>
      </h1>

      {narrow ? (
        <MobileMenu status={status} isStale={isStale} pages={pages} />
      ) : (
        <>
          {pages?.()}

          {/* `ml-auto` rather than `justify-between`, so the badge stays hard right
              whether or not there are pages between it and the title. */}
          <div className="ml-auto shrink-0">
            <ConnectionBadge status={status} isStale={isStale} />
          </div>
        </>
      )}
    </header>
  )
}
