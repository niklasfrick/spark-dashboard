import { describe, expect, it } from 'vitest'
import { placeBeside, placePopover, POPOVER_GAP, VIEWPORT_MARGIN, type AnchorBox } from './popoverPlacement'

// The SLO settings dialog is 14rem wide and about 200px tall; the cog is 24px.
const DIALOG = { width: 224, height: 200 }
const LAPTOP = { width: 1280, height: 800 }

/** A 24px trigger with its top-left corner at (x, y). */
function cogAt(x: number, y: number): AnchorBox {
  return { left: x, top: y, right: x + 24, bottom: y + 24 }
}

describe('placePopover', () => {
  it('opens below the trigger with right edges aligned when there is room', () => {
    const cog = cogAt(600, 100)

    expect(placePopover(cog, DIALOG, LAPTOP)).toEqual({
      top: cog.bottom + POPOVER_GAP,
      left: cog.right - DIALOG.width,
    })
  })

  it('opens rightwards from a trigger at the left of the page', () => {
    // A single-engine host: the cog leads the panel's actions row, and the
    // panel sits at the page's left edge.
    const cog = cogAt(20, 100)

    expect(placePopover(cog, DIALOG, LAPTOP)).toEqual({
      top: cog.bottom + POPOVER_GAP,
      left: cog.left,
    })
  })

  it('shifts in from the right edge of the viewport', () => {
    const cog = cogAt(LAPTOP.width - 26, 100)

    expect(placePopover(cog, DIALOG, LAPTOP).left).toBe(
      LAPTOP.width - VIEWPORT_MARGIN - DIALOG.width,
    )
  })

  it('shifts in from the left edge when neither alignment fits there', () => {
    // A trigger hard against the left edge, and a popover wider than the room
    // to its left: aligned to the trigger it would still touch the edge.
    const cog = cogAt(2, 100)

    expect(placePopover(cog, DIALOG, LAPTOP).left).toBe(VIEWPORT_MARGIN)
  })

  it('flips above a trigger near the bottom of the viewport', () => {
    const cog = cogAt(600, 700)

    expect(placePopover(cog, DIALOG, LAPTOP).top).toBe(cog.top - POPOVER_GAP - DIALOG.height)
  })

  it('stays on screen when its trigger is below the bottom of it', () => {
    // A trigger that the keyboard has covered, with room above it for the popover.
    const { top } = placePopover(cogAt(600, 900), DIALOG, LAPTOP)

    expect(top).toBe(LAPTOP.height - VIEWPORT_MARGIN - DIALOG.height)
  })

  it('shifts up to fit when there is room neither below nor above', () => {
    const short = { width: 1280, height: 300 }
    const cog = cogAt(600, 120)

    expect(placePopover(cog, DIALOG, short).top).toBe(
      short.height - VIEWPORT_MARGIN - DIALOG.height,
    )
  })

  it('keeps the top-left corner on screen when the viewport is smaller than the popover', () => {
    const tiny = { width: 200, height: 150 }

    expect(placePopover(cogAt(150, 100), DIALOG, tiny)).toEqual({
      top: VIEWPORT_MARGIN,
      left: VIEWPORT_MARGIN,
    })
  })

  it('stays inside the viewport wherever the trigger is', () => {
    for (let x = 0; x <= LAPTOP.width - 24; x += 64) {
      for (let y = 0; y <= LAPTOP.height - 24; y += 64) {
        const { top, left } = placePopover(cogAt(x, y), DIALOG, LAPTOP)

        expect(left, `left at (${x}, ${y})`).toBeGreaterThanOrEqual(VIEWPORT_MARGIN)
        expect(top, `top at (${x}, ${y})`).toBeGreaterThanOrEqual(VIEWPORT_MARGIN)
        expect(left + DIALOG.width, `right at (${x}, ${y})`).toBeLessThanOrEqual(
          LAPTOP.width - VIEWPORT_MARGIN,
        )
        expect(top + DIALOG.height, `bottom at (${x}, ${y})`).toBeLessThanOrEqual(
          LAPTOP.height - VIEWPORT_MARGIN,
        )
      }
    }
  })
})

describe('placeBeside', () => {
  const settings = { width: 344, height: 400 }
  const viewport = { width: 1280, height: 800 }

  it('goes to the right of the panel, level with its top', () => {
    const panel = { left: 8, right: 400, top: 60, bottom: 300 }
    expect(placeBeside(panel, settings, viewport)).toEqual({ left: 406, top: 60 })
  })

  it('goes to the left of a panel with no room to its right, and stays on screen', () => {
    const panel = { left: 900, right: 1272, top: 600, bottom: 792 }
    expect(placeBeside(panel, settings, viewport)).toEqual({ left: 900 - 6 - 344, top: 392 })
  })

  it('goes below a panel as wide as the page, or above it where that is the only place', () => {
    const wide = { left: 8, right: 1272 }
    expect(placeBeside({ ...wide, top: 60, bottom: 300 }, settings, viewport)).toEqual({
      left: 1272 - 344,
      top: 306,
      maxHeight: 486,
    })
    expect(placeBeside({ ...wide, top: 500, bottom: 740 }, settings, viewport)).toMatchObject({
      top: 500 - 6 - 400,
    })
  })

  it('scrolls in the room there is rather than cover the panel', () => {
    const tall = { width: 344, height: 700 }
    const above = { left: 8, right: 1272, top: 60, bottom: 400 }
    expect(placeBeside(above, tall, viewport)).toMatchObject({ top: 406, maxHeight: 386 })
    const below = { left: 8, right: 1272, top: 400, bottom: 740 }
    expect(placeBeside(below, tall, viewport)).toMatchObject({ top: 8, maxHeight: 386 })
  })

  it('covers as little as it can of a panel that leaves no room anywhere', () => {
    const middle = { left: 330, right: 1000, top: 60, bottom: 790 }
    expect(placeBeside(middle, settings, viewport)).toEqual({ left: 8, top: 60 })
    const page = { left: 8, right: 1272, top: 60, bottom: 790 }
    expect(placeBeside(page, settings, viewport)).toEqual({ left: 1280 - 8 - 344, top: 60 })
  })
})
