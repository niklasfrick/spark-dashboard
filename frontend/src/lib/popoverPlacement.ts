/**
 * Where a popover anchored to a trigger goes, so that all of it is on screen.
 *
 * A popover that opens from inside a panel cannot be positioned within it: the
 * panel, its frame and the grid all clip, and a dialog cut off at the panel's
 * edge cannot be used. So it is positioned against the viewport instead, from
 * the trigger's own box, and this is the arithmetic that keeps it in view.
 *
 * Pure, so the rules are tested here rather than through a layout engine.
 */

/** The parts of a `DOMRect` placement reads; one is assignable to it. */
export interface AnchorBox {
  top: number
  left: number
  right: number
  bottom: number
}

export interface BoxSize {
  width: number
  height: number
}

/** Viewport coordinates for the popover's top-left corner. */
export interface PopoverPlacement {
  top: number
  left: number
  /** The height there is, where that is less than the viewport's own. */
  maxHeight?: number
}

/** Between the trigger and the popover. */
export const POPOVER_GAP = 4

/** Between a panel and the settings beside it: the gap of the grid. */
export const BESIDE_GAP = 6

/** Less than this above or below a panel is no place to work through a form. */
const LEAST_ROOM = 280

/** Kept clear between the popover and the viewport's edges. */
export const VIEWPORT_MARGIN = 8

/**
 * Below the trigger with right edges aligned — where the dashboard's popovers
 * have always opened — unless that leaves the viewport:
 *
 * - **Horizontally**, a popover that would run off the left edge is aligned to
 *   the trigger's left instead, so it opens rightwards. A trigger at the left of
 *   the page is exactly where an operator on a single-engine host finds the
 *   SLO cog. Whatever is chosen is then shifted to fit.
 * - **Vertically**, one with no room below flips above the trigger when there
 *   is room there. Whatever is chosen is then shifted to fit, which a trigger
 *   that a phone's keyboard covers needs on either side.
 *
 * When the viewport is smaller than the popover, its top-left corner wins: the
 * start of a dialog is the part that says what it is.
 */
export function placePopover(
  anchor: AnchorBox,
  popover: BoxSize,
  viewport: BoxSize,
): PopoverPlacement {
  const rightAligned = anchor.right - popover.width
  const left = clamp(
    rightAligned >= VIEWPORT_MARGIN ? rightAligned : anchor.left,
    VIEWPORT_MARGIN,
    viewport.width - VIEWPORT_MARGIN - popover.width,
  )

  const below = anchor.bottom + POPOVER_GAP
  const above = anchor.top - POPOVER_GAP - popover.height
  const fitsBelow = below + popover.height <= viewport.height - VIEWPORT_MARGIN
  const top = clamp(
    !fitsBelow && above >= VIEWPORT_MARGIN ? above : below,
    VIEWPORT_MARGIN,
    viewport.height - VIEWPORT_MARGIN - popover.height,
  )

  return { top, left }
}

/**
 * Beside a panel, so the operator sees what a setting changes in it: to its
 * right, or to its left, with top edges aligned. A panel with no room on either
 * side has it below or above, as high as the room there is. One that leaves none
 * anywhere is covered from the side with the most, and by no more than it takes.
 */
export function placeBeside(
  panel: AnchorBox,
  popover: BoxSize,
  viewport: BoxSize,
): PopoverPlacement {
  const right = panel.right + BESIDE_GAP
  const left = panel.left - BESIDE_GAP - popover.width
  const lastLeft = viewport.width - VIEWPORT_MARGIN - popover.width
  const top = clamp(
    panel.top,
    VIEWPORT_MARGIN,
    viewport.height - VIEWPORT_MARGIN - popover.height,
  )
  if (right <= lastLeft) return { top, left: right }
  if (left >= VIEWPORT_MARGIN) return { top, left }

  const below = viewport.height - VIEWPORT_MARGIN - panel.bottom - BESIDE_GAP
  const above = panel.top - BESIDE_GAP - VIEWPORT_MARGIN
  const under = popover.height <= below || below >= above
  const room = under ? below : above
  if (room >= Math.min(popover.height, LEAST_ROOM)) {
    return {
      top: under
        ? panel.bottom + BESIDE_GAP
        : panel.top - BESIDE_GAP - Math.min(popover.height, room),
      left: clamp(panel.right - popover.width, VIEWPORT_MARGIN, lastLeft),
      maxHeight: room,
    }
  }
  const roomier = viewport.width - panel.right >= panel.left ? lastLeft : VIEWPORT_MARGIN
  return { top, left: Math.max(VIEWPORT_MARGIN, roomier) }
}

/** `value` within `[min, max]`, with `min` winning when the range is empty. */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}
