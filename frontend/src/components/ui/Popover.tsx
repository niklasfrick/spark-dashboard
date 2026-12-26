import { useEffect, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { ANCHORED_POPOVER, useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { cn } from '@/lib/utils'

interface TriggerProps {
  ref: Ref<HTMLButtonElement>
  onClick: () => void
  'aria-haspopup': 'dialog'
  'aria-expanded': boolean
}

interface PopoverProps {
  /** What a screen reader calls it. */
  label: string
  /** The button it opens from: `(props) => <Button {...props}>…</Button>`. */
  trigger: (props: TriggerProps) => ReactNode
  /** In px, where the screen is that wide. */
  width: number
  /** For a control that mounts because the operator just asked for what it opens. */
  initiallyOpen?: boolean
  /** Rows to the edge, rather than a form with room around it. */
  menu?: boolean
  /** Given the way to close it. */
  children: (close: () => void) => ReactNode
}

/**
 * Anything that opens over the page: a button, and the dialog beside it.
 *
 * It renders into the body rather than where it opens: a panel, its frame and
 * the grid all clip, and a dialog cut off at a panel's edge cannot be used. It
 * is placed from the trigger's own box and kept inside the viewport.
 */
export function Popover({
  label,
  trigger,
  width,
  initiallyOpen,
  menu = false,
  children,
}: PopoverProps) {
  const { open, setOpen, toggle, containerRef, popoverRef } =
    useDismissablePopover<HTMLButtonElement>(initiallyOpen)
  useAnchoredPosition(open, containerRef, popoverRef)

  // However it was closed, what had the focus in it is gone, and the operator
  // goes on from the button they opened it with.
  useEffect(() => {
    if (!open) return
    const button = containerRef.current
    return () => {
      if (document.activeElement === document.body) button?.focus()
    }
  }, [open, containerRef])

  return (
    <>
      {trigger({
        ref: containerRef,
        onClick: toggle,
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
      })}
      {open &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            tabIndex={-1}
            aria-label={label}
            style={{ ...ANCHORED_POPOVER, width: `min(${width}px, 100vw - 16px)` }}
            className={cn(POPOVER, menu ? 'p-1' : 'p-3.5')}
          >
            {children(() => setOpen(false))}
          </div>,
          document.body,
        )}
    </>
  )
}

/** What floats over the page. DESIGN.md, "Elevation & Depth". */
export const POPOVER =
  'z-50 rounded-sm border-2 border-ink bg-panel outline-none transition-opacity ease-out starting:opacity-0'
