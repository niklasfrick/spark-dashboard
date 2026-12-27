import { Menu, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { cn } from '@/lib/utils'
import { Button } from './ui/controls'
import { POPOVER } from './ui/Popover'

/**
 * The burger in the phone's header, and the panel it opens under it: the pages,
 * and then the controls a wider header has room for.
 *
 * The scrim lies under every dialog, and keeps the closing tap off the panels
 * behind it.
 */
export function MobileMenu({
  pages,
  controlsRef,
  givesWay = false,
}: {
  /** The page list. It calls `closeMenu` once the operator has gone to a page. */
  pages?: (closeMenu: () => void) => ReactNode
  /** Where the page puts its own controls, while the menu is open. */
  controlsRef: Ref<HTMLDivElement>
  /** Something opened from the menu needs the page in view. The menu closes for
   *  it, and may be opened again over it. */
  givesWay?: boolean
}) {
  const { open, setOpen, toggle, containerRef } = useDismissablePopover<HTMLDivElement>()
  const burgerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const close = () => setOpen(false)

  const [gaveWay, setGaveWay] = useState(givesWay)
  if (gaveWay !== givesWay) {
    setGaveWay(givesWay)
    if (givesWay) setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const burger = burgerRef.current
    // Only the page, not all but the menu: a dialog opened from here is in the body.
    const page = document.querySelector('main')
    page?.setAttribute('inert', '')
    return () => {
      page?.removeAttribute('inert')
      // Unless what was opened from here has it.
      if (document.activeElement === document.body) burger?.focus()
    }
  }, [open])

  // What the menu gave way to is gone, and so is the row it was opened from.
  useEffect(() => {
    if (!givesWay) return
    const burger = burgerRef.current
    return () => {
      if (document.activeElement === document.body) burger?.focus()
    }
  }, [givesWay])

  return (
    <div ref={containerRef} className="shrink-0">
      {open && (
        <div
          data-testid="menu-scrim"
          aria-hidden
          onClick={close}
          className="fixed inset-0 bg-page/70"
        />
      )}

      <Button
        ref={burgerRef}
        kind="quiet"
        square
        onClick={toggle}
        aria-label={open ? 'Close menu' : 'Open menu'}
        aria-expanded={open}
        aria-controls={panelId}
        className="relative"
      >
        {open ? <X aria-hidden /> : <Menu aria-hidden />}
      </Button>

      {open && (
        <div
          id={panelId}
          className={cn(
            POPOVER,
            'absolute inset-x-2 top-full max-h-[calc(100dvh-4rem)] divide-y divide-rule overflow-y-auto overscroll-contain p-1 *:py-1',
          )}
        >
          {pages?.(close)}
          <div ref={controlsRef} className="flex flex-col gap-1 empty:hidden" />
        </div>
      )}
    </div>
  )
}
