import { useLayoutEffect, type CSSProperties, type RefObject } from 'react'
import { placePopover, VIEWPORT_MARGIN } from '@/lib/popoverPlacement'

/** The height there is to show a popover in, set on it by `useAnchoredPosition`. */
export const POPOVER_MAX_HEIGHT = 'var(--popover-max-height)'

/**
 * What every popover placed by `useAnchoredPosition` wears, beside its width.
 *
 * It starts in the top-left corner rather than wherever it falls in the page,
 * which for a portal is below the last pixel of the screen: a field in it takes
 * focus before the first placement, and a phone scrolls to where that field is.
 */
export const ANCHORED_POPOVER: CSSProperties = {
  position: 'fixed',
  top: 0,
  left: 0,
  maxHeight: POPOVER_MAX_HEIGHT,
  overflowY: 'auto',
  // At its end the page under it stays where it is.
  overscrollBehavior: 'contain',
}

/**
 * Keeps a `position: fixed` popover next to its trigger and inside the
 * viewport, for as long as `active` is true.
 *
 * For a popover rendered outside the clipping containers it opens from — a
 * portal — which therefore cannot be laid out relative to its trigger by CSS.
 * The placement is `placePopover`'s, or the one given; this hook supplies the boxes, and places
 * again in every frame in which any of them has moved.
 *
 * Every frame, because the trigger can move with no event to say so. The grid
 * animates its panels to a new row height for 200ms after the window has
 * finished resizing, and it does the same when a notice above the page takes
 * some of its height, which fires no event at all. No observer reports an
 * element's position either; ResizeObserver only sees its size. So the boxes
 * are read once a frame while the popover is open, which also covers a scroll
 * of any ancestor (the stacked grid on a phone scrolls its own container, not
 * the page), a resized window and a popover that changes size. Nothing runs
 * while it is closed, and a frame in which nothing moved writes nothing.
 *
 * What it is kept inside is the part of the page an on-screen keyboard leaves,
 * and a popover taller than that scrolls.
 *
 * The coordinates are written straight onto the element rather than held in
 * state: they change on every frame of a move, and nothing else in the render
 * depends on them. The first placement runs as a layout effect, so the popover
 * is placed before the frame it first appears in is painted.
 */
export function useAnchoredPosition(
  active: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  popoverRef: RefObject<HTMLElement | null>,
  placement = placePopover,
): void {
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const popover = popoverRef.current
    if (!active || !anchor || !popover) return

    let placed = ''
    let visible: VisiblePart | null = null
    function place() {
      if (!anchor || !popover) return
      visible = visiblePart(visible)
      const from = anchor.getBoundingClientRect()
      const box = popover.getBoundingClientRect()
      const { top, left, maxHeight = visible.height - 2 * VIEWPORT_MARGIN } = placement(
        {
          left: from.left,
          right: from.right,
          top: from.top - visible.top,
          bottom: from.bottom - visible.top,
        },
        {
          width: box.width,
          // All of it, also while it scrolls in less.
          height: box.height + popover.scrollHeight - popover.clientHeight,
        },
        { width: document.documentElement.clientWidth, height: visible.height },
      )
      const at = `${top + visible.top},${left},${maxHeight}`
      if (at === placed) return
      placed = at
      popover.style.setProperty('--popover-max-height', `${maxHeight}px`)
      popover.style.top = `${top + visible.top}px`
      popover.style.left = `${left}px`
    }

    place()
    let frame = requestAnimationFrame(function follow() {
      place()
      frame = requestAnimationFrame(follow)
    })

    return () => cancelAnimationFrame(frame)
  }, [active, anchorRef, popoverRef, placement])
}

interface VisiblePart {
  top: number
  height: number
}

/**
 * The part of the page's height that is on screen. A keyboard shrinks only the
 * visual viewport, never the page. So does a pinch, but that is the operator
 * looking closer, and a popover that moved to stay in view would run from the
 * finger: until they zoom back out, what was visible `before` still counts.
 */
function visiblePart(before: VisiblePart | null): VisiblePart {
  const visual = window.visualViewport
  if (visual && visual.scale <= 1.01) return { top: visual.offsetTop, height: visual.height }
  return before ?? { top: 0, height: document.documentElement.clientHeight }
}
