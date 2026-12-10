/**
 * When a page is showing the collapsed single column rather than the layout the
 * operator authored.
 *
 * Its own module because two components have to mean exactly the same thing by
 * it: the grid, which goes static, records no geometry and drops its row cap
 * when the column collapses, and the edit bar above it, which tells the
 * operator that moving and resizing wait for a wider screen for as long as that
 * is true. Two answers to this question would leave a stacked grid draggable
 * while the bar says it is not, or the other way round.
 */

/**
 * Container width in px at or below which the grid collapses to one column.
 * The collapse is the engine's own responsive path, driven by the grid
 * element's measured size (`breakpointForWindow` defaults to false): gridstack
 * caches the authored 12-column layout before collapsing and restores it
 * verbatim on the way back, which the #68 spike confirmed is lossless. Never
 * persist what the collapsed grid looks like.
 */
export const SINGLE_COLUMN_BREAKPOINT = 640

/**
 * Row height in px for the collapsed single column.
 *
 * The narrow layout already scrolls, so there is nothing to fit: deriving the
 * row height from the viewport only squeezes panels on a short screen until
 * their content is dropped. 120px is the smallest row height at which a two-row
 * panel of any type keeps its full rendering: a two-row panel leaves ~211px of
 * content after the frame's title row, which clears the engine panels' 200px
 * tiles-only threshold and the hardware panels' 96px compact threshold in
 * `panels/mode`.
 *
 * A constant rather than `height / GRID_MAX_ROWS` also keeps the layout stable
 * when mobile browser chrome collapses while scrolling: the rows do not resize
 * under the reader as the viewport does.
 */
export const NARROW_CELL_HEIGHT = 120

/** Zero width is not narrow — it is unmeasured, which is what jsdom and the
 *  first frame before layout both report. */
export function isNarrow(width: number): boolean {
  return width > 0 && width <= SINGLE_COLUMN_BREAKPOINT
}
