import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Everything a popover needs to open, close, and be dismissed. */
export interface DismissablePopover<T extends HTMLElement, P extends HTMLElement = HTMLDivElement> {
  open: boolean
  setOpen: (open: boolean) => void
  toggle: () => void
  /** Put this on the element that holds the trigger *and* the popover — a
   *  pointer inside it is not "outside". For a popover rendered elsewhere, the
   *  trigger alone. */
  containerRef: RefObject<T | null>
  /** Put this on the popover itself when it renders somewhere else — a portal
   *  out of a panel that would clip it. A pointer inside it is not "outside"
   *  either, and it has the focus once it opens, unless something in it took
   *  that: give it a `tabIndex` of -1. Unused by a popover that renders inside
   *  its container. */
  popoverRef: RefObject<P | null>
}

/** Every open popover as the elements a pointer is inside of, last opened last. */
const openPopovers: Array<() => Array<HTMLElement | null>> = []

/**
 * A popover that closes when the pointer goes down outside it, or on Escape.
 *
 * Both are what a reader expects of anything that covers the page, and getting
 * either wrong strands the operator behind a panel they cannot dismiss — so the
 * dashboard has one implementation rather than one per popover.
 *
 * One can open from inside another, wherever it renders: a pointer inside the
 * later one is not outside the earlier, and Escape closes the last one opened.
 *
 * It starts closed unless told otherwise, for a control that mounts because the
 * operator just asked for what it opens.
 *
 * Nothing is listened for while it is closed: a page of closed popovers costs
 * no document-level handlers at all.
 */
export function useDismissablePopover<
  T extends HTMLElement,
  P extends HTMLElement = HTMLDivElement,
>(initiallyOpen = false): DismissablePopover<T, P> {
  const [open, setOpen] = useState(initiallyOpen)
  const containerRef = useRef<T | null>(null)
  const popoverRef = useRef<P | null>(null)

  // A portal is the last thing in the document, so without this the keyboard
  // reaches it only after everything else on the page.
  useLayoutEffect(() => {
    const popover = popoverRef.current
    if (open && !popover?.contains(document.activeElement)) popover?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return

    const elements = () => [containerRef.current, popoverRef.current]
    openPopovers.push(elements)

    function onPointerDown(event: MouseEvent | TouchEvent) {
      const target = event.target as Node
      const inside = openPopovers
        .slice(openPopovers.indexOf(elements))
        .some((popover) => popover().some((element) => element?.contains(target)))
      if (containerRef.current && !inside) {
        setOpen(false)
      }
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && openPopovers.at(-1) === elements) setOpen(false)
    }

    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('touchstart', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      openPopovers.splice(openPopovers.indexOf(elements), 1)
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('touchstart', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return {
    open,
    setOpen,
    toggle: () => setOpen((current) => !current),
    containerRef,
    popoverRef,
  }
}
