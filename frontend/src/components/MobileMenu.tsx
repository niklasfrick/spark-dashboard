import { useEffect, useId, useRef, type ReactNode } from 'react'
import { ConnectionAlert, ConnectionBadge } from './ConnectionBadge'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import type { ConnectionStatus } from '@/hooks/useMetrics'

/**
 * The burger in the stacked header, and the panel it opens under it.
 *
 * `open` is the only state. The markup carries it as `data-open`, and the
 * `.mobile-menu` transitions in `index.css` do the moving: a CSS transition
 * starts from wherever the last one had got to, so a tap mid-animation turns it
 * around without a jump.
 *
 * The panel stays mounted while it is closed, for the close animation. `inert`
 * and `visibility` take it out of the tab order and away from assistive
 * technology.
 *
 * The scrim lies under every dialog, and keeps the closing tap off the panels
 * behind it.
 */
export function MobileMenu({
  status,
  isStale,
  pages,
}: {
  status: ConnectionStatus
  isStale: boolean
  /** The page list. It calls `closeMenu` once the operator has gone to a page. */
  pages?: (closeMenu: () => void) => ReactNode
}) {
  const { open, setOpen, toggle, containerRef } = useDismissablePopover<HTMLDivElement>()
  const burgerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const close = () => setOpen(false)

  useEffect(() => {
    if (!open) return
    const burger = burgerRef.current
    // Only the page, not all but the menu: a dialog opened from here is in the body.
    const page = document.querySelector('main')
    page?.setAttribute('inert', '')
    return () => {
      page?.removeAttribute('inert')
      burger?.focus()
    }
  }, [open])

  return (
    <div ref={containerRef} className="mobile-menu ml-auto shrink-0" data-open={open}>
      <div
        data-testid="menu-scrim"
        aria-hidden
        onClick={close}
        style={{ visibility: open ? 'visible' : 'hidden' }}
        className="mobile-menu-scrim fixed inset-0 bg-black/60"
      />

      <button
        ref={burgerRef}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={panelId}
        // The negative margins keep the 44px target from making the header taller.
        className="relative -my-1.5 -mr-3 block size-11 rounded-md text-zinc-200"
      >
        <span className="sr-only">{open ? 'Close menu' : 'Open menu'}</span>
        <span aria-hidden className="mobile-menu-burger absolute inset-0">
          <span />
          <span />
          <span />
        </span>
        <ConnectionAlert status={status} />
      </button>

      <div
        id={panelId}
        inert={!open}
        style={{ visibility: open ? 'visible' : 'hidden' }}
        className="mobile-menu-panel absolute inset-x-2 top-full mt-1 max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain rounded-lg border border-white/[0.08] bg-[#0d0d10] p-2 shadow-2xl"
      >
        <div className="mobile-menu-item mb-2 flex">
          <ConnectionBadge status={status} isStale={isStale} />
        </div>
        {pages?.(close)}
      </div>
    </div>
  )
}
