import 'gridstack/dist/gridstack.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  GridStack,
  GridStackItem,
  type GridItemHTMLElement,
  type GridStackHandle,
  type GridStackNode,
  type GridStackOptions,
} from 'gridstack/dist/react'
import { useElementSize } from '@/hooks/useElementSize'
import {
  judgeDrop,
  requestedCells,
  type Gesture,
  type LayoutChange,
} from '@/lib/dashboard/editing'
import { readGeometry, GRID_COLUMNS, GRID_MAX_ROWS, type PanelGeometry } from '@/lib/dashboard/grid'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { isNarrow, NARROW_CELL_HEIGHT, SINGLE_COLUMN_BREAKPOINT } from './breakpoint'
import { GridPanel } from './GridPanel'
import type { PanelEdits } from './PanelSettings'

/**
 * Row height until the container has been measured. jsdom never measures, so
 * this is also what every unit test runs on; the number itself is arbitrary
 * because the measured layout replaces it on the first ResizeObserver tick.
 */
const FALLBACK_CELL_HEIGHT = 80

/**
 * The row cap outside an edit session: high enough to be no cap at all.
 *
 * Zero is the library's own word for "no limit" — but only when a grid is
 * built with it. Handed to `updateOptions` it is read as a limit first, and
 * every page taller than zero rows is compacted to fit it: leaving edit mode
 * would snap the whole page upward, authored gaps and all, and show an
 * arrangement nobody saved until the next reload.
 *
 * A number the engine can never exceed avoids both. The collapsed column is
 * the tallest a page ever gets, and it cannot be taller than one row per cell
 * — panels do not overlap, so their heights sum to at most the whole grid.
 */
const UNCAPPED_ROWS = GRID_COLUMNS * GRID_MAX_ROWS

/**
 * Where the pointer was when the grid raised a gesture event.
 *
 * The library hands its own synthetic event to the callback, carrying the
 * pointer coordinates copied off the mouse event underneath. Null for anything
 * without them, which is what keeps a missing coordinate from reading as a drag
 * back to the top-left corner.
 */
function pointerAt(event: Event): { x: number; y: number } | null {
  const { clientX, clientY } = event as MouseEvent

  return typeof clientX === 'number' && typeof clientY === 'number'
    ? { x: clientX, y: clientY }
    : null
}

/** What an edit session wants to hear from the grid. Absent means read-only
 *  viewing, which is what the dashboard is nearly all of the time. */
export interface GridEditing {
  /** Where the engine has put panels, after a drop it accepted. */
  onLayoutChange: (changes: LayoutChange[]) => void
  /** A drag or resize has begun, so whatever the operator was told last is spent. */
  onGestureStart: () => void
  /** The named panel asked for a placement the page had no room for. */
  onOutOfRoom: (panelId: string) => void
}

/**
 * The per-panel affordances an open session adds to each frame: what the
 * operator can change about the named panel, from its gear and its X.
 *
 * Separate from `GridEditing` on purpose: that object is the grid library's
 * contract, while this is what each frame offers the operator directly.
 */
export type PanelChrome = (panelId: string) => PanelEdits

/**
 * One dashboard page as a grid of panels.
 *
 * Fit-to-viewport is the defining property on desktop: the row height is the
 * measured container height divided by the row cap, so a full page exactly
 * fills the space and never scrolls. Below the breakpoint the engine stacks
 * panels into a single column and the container scrolls instead — the one place
 * scrolling is the design — so the row height there is the fixed legible
 * `NARROW_CELL_HEIGHT` rather than the viewport's: there is nothing left to fit.
 *
 * The grid is static unless an edit session is passed (#83), which is what keeps
 * every panel interaction — chart tooltips, log filters, engine tabs — working
 * the rest of the time.
 */
export function GridPage({
  page,
  editing,
  chrome,
  reveal,
}: {
  page: DashboardPage
  editing?: GridEditing
  chrome?: PanelChrome
  /** The panel the operator just put on the page, which is brought into view. */
  reveal?: string | null
}) {
  const [containerRef, { width, height }] = useElementSize<HTMLDivElement>()
  const measured = height > 0
  const narrow = isNarrow(width)
  const cellHeight = narrow
    ? NARROW_CELL_HEIGHT
    : measured
      ? Math.floor(height / GRID_MAX_ROWS)
      : FALLBACK_CELL_HEIGHT
  // A session edits the same authored layout at any width, but nothing may be
  // rearranged on the collapsed column: it is derived from the layout being
  // edited, so a drag there would author cells in a grid one column wide.
  const draggable = Boolean(editing) && !narrow

  // Whether the grid may collapse yet: not until it holds the panels (#139).
  //
  // The engine only stacks panels in reading order when its column count
  // changes — it sorts them by row, then column, and lays them out again from
  // the top. Handed the breakpoint while it is still empty, a grid that opens
  // narrow is one column before it has a single panel, and then takes them one
  // at a time in the order the page stores them, each pushing whatever already
  // sits on its rows further down. That is every phone, on every load and
  // every page switch.
  //
  // So the panels go in at their desktop cells first, and the collapse that
  // follows is the same 12 → 1 change a narrowing window makes, which is also
  // what caches the authored layout for widening to restore. It still lands
  // before the first paint. The wrapper creates the grid in a layout effect and
  // re-renders so each panel can add itself to it; the state set here joins
  // that render, in which the wrapper applies changed options only after its
  // panels' own effects have run. The grid browser spec checks the first frame.
  const gridHandle = useRef<GridStackHandle>(null)
  const [collapsible, setCollapsible] = useState(false)
  useLayoutEffect(() => {
    if (gridHandle.current?.getGrid()) setCollapsible(true)
  }, [])

  // Whether the grid animates yet: not until the measured row height has been
  // painted. The page arriving is not a layout change.
  //
  // The first frame is painted at the fallback row height, and the measured
  // one replaces it a frame later. Handed both in one options update, the
  // engine turns its transitions on first and only then sets the row height,
  // so every panel would grow and slide from the fallback to its fitted size
  // for 300ms, on every load and page switch, at any width.
  //
  // So animation is switched on two frames later. The first frame lays the
  // panels out at the measured height with transitions still off, and by the
  // second there is nothing left to move. One frame would not be enough on its
  // own: a row height and a transition switched on before the same frame are
  // animated together.
  const [animated, setAnimated] = useState(false)
  useEffect(() => {
    if (!measured || animated) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setAnimated(true))
    })
    return () => cancelAnimationFrame(frame)
  }, [measured, animated])

  const options = useMemo(
    (): GridStackOptions => ({
      column: GRID_COLUMNS,
      columnOpts: collapsible
        ? { columnMax: GRID_COLUMNS, breakpoints: [{ w: SINGLE_COLUMN_BREAKPOINT, c: 1 }] }
        : undefined,
      // The cap is the engine's only while an edit session is open, and only on
      // a desktop-width grid. Outside one it must stay off: the engine clamps
      // every node into the cap when it re-adds them during a column change,
      // and the single-column stack legitimately needs more rows than the cap.
      // A number, not undefined — `updateOptions` ignores an absent maxRow, so
      // leaving edit mode has to say the cap is gone in as many words — and not
      // zero, which it would read as a cap of none; see `UNCAPPED_ROWS`.
      maxRow: draggable ? GRID_MAX_ROWS : UNCAPPED_ROWS,
      cellHeight,
      margin: 3,
      // Authored gaps are authored. Without floating, the engine compacts
      // everything upward on load and quietly rewrites the operator's layout.
      float: true,
      staticGrid: !draggable,
      // No animation until the measured row height has been painted, which is
      // after the first paint (see `animated`). Until then the engine is placing
      // panels where the page starts rather than moving them: animated, every
      // panel would fly in from the top-left cell, a page opening narrow would
      // be seen collapsing, and every panel would then grow into its row height.
      animate: animated,
    }),
    [animated, cellHeight, collapsible, draggable],
  )

  // The gesture under way: what it is doing, where the panel started, and where
  // the pointer was when it began.
  const gesture = useRef<{
    kind: Gesture
    before: PanelGeometry
    from: { x: number; y: number }
  } | null>(null)

  const beginGesture = useCallback(
    (kind: Gesture) => (event: Event, element: GridItemHTMLElement) => {
      const node = element.gridstackNode
      const from = pointerAt(event)
      gesture.current = node && from ? { kind, before: readGeometry(node), from } : null
      editing?.onGestureStart()
    },
    [editing],
  )

  const endGesture = useCallback(
    (event: Event, element: GridItemHTMLElement) => {
      const attempt = gesture.current
      gesture.current = null

      const node = element.gridstackNode
      const to = pointerAt(event)
      const grid = node?.grid
      if (!attempt || !to || !grid || node.id === undefined) return

      const requested = requestedCells(
        attempt.kind,
        attempt.before,
        { dx: to.x - attempt.from.x, dy: to.y - attempt.from.y },
        { width: grid.cellWidth(), height: grid.getCellHeight(true) },
      )

      if (judgeDrop(attempt.before, requested, readGeometry(node)) === 'out-of-room') {
        editing?.onOutOfRoom(String(node.id))
      }
    },
    [editing],
  )

  // The collapsed column is the engine's own derivation of the authored
  // layout, made when its column count drops to one (see `collapsible`). A panel
  // added to the column afterwards is not sorted into it: the engine drops it on
  // its desktop row and pushes whatever sits there down. A panel removed leaves
  // its rows empty, since authored gaps are kept (`float`). So when a panel
  // comes or goes on the column, the column is derived again, the way a
  // narrowing window derives it: out to the authored layout the engine cached
  // on the way in, which holds the newcomer's desktop cells too, and back down
  // to one column.
  //
  // In a microtask, because the wrapper removes a panel in one, and because a
  // relayout inside the engine's own event would run in the middle of its add.
  const restack = useCallback(() => {
    queueMicrotask(() => {
      const grid = gridHandle.current?.getGrid()
      if (grid?.getColumn() !== 1) return
      grid.column(GRID_COLUMNS)
      grid.column(1)
    })
  }, [])

  // The wrapper takes a removed panel off the engine but leaves its element in
  // the grid, empty and still covering the panel's cells: any panel later moved
  // or restacked under it could no longer be clicked there. It keeps the element
  // for a panel dragged between grids, which this page never does.
  const onRemoved = useCallback(
    (_event: Event, nodes: GridStackNode[]) => {
      for (const node of nodes) node.el?.remove()
      restack()
    },
    [restack],
  )

  // A panel put on the page can land anywhere in a column taller than the
  // screen. A frame later, so the column has been derived again around it.
  useEffect(() => {
    if (!reveal) return
    const frame = requestAnimationFrame(() => {
      containerRef.current
        ?.querySelector(`[gs-id="${CSS.escape(reveal)}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [reveal, containerRef])

  const beginMove = useMemo(() => beginGesture('move'), [beginGesture])
  const beginResize = useMemo(() => beginGesture('resize'), [beginGesture])

  const handleChange = useCallback(
    (_event: Event, nodes: GridStackNode[]) => {
      // Belt and braces with the static grid above: a collapsed grid reports
      // one-column coordinates, which are derived rather than authored, and
      // recording them would let a save overwrite a desktop layout with a
      // phone's.
      if (narrow) return
      editing?.onLayoutChange(
        nodes
          .filter((node) => node.id !== undefined)
          .map((node) => ({ id: String(node.id), geometry: readGeometry(node) })),
      )
    },
    [narrow, editing],
  )

  return (
    <div
      ref={containerRef}
      // Inline rather than Tailwind: the height feeds the row-height math, and
      // the column scrolls a panel into view, so both must hold anywhere the
      // component renders — including the browser test project, which runs no
      // Tailwind build.
      style={{ height: '100%', overflowX: 'hidden', overflowY: narrow ? 'auto' : 'hidden' }}
      className="min-h-0"
    >
      {/* No page selection of its own: the editor around the grid provides it,
          so every following panel here and the edit bar's engine rotation
          share one. */}
      <GridStack
        ref={gridHandle}
        options={options}
        onChange={draggable ? handleChange : undefined}
        onDragStart={draggable ? beginMove : undefined}
        onDragStop={draggable ? endGesture : undefined}
        onResizeStart={draggable ? beginResize : undefined}
        onResizeStop={draggable ? endGesture : undefined}
        onAdded={restack}
        onRemoved={onRemoved}
      >
        {page.panels.map((panel) => (
          <GridStackItem key={panel.id} id={panel.id} options={panel.geometry}>
            <GridPanel
              panel={panel}
              editing={Boolean(editing)}
              movable={draggable}
              edits={chrome?.(panel.id)}
            />
          </GridStackItem>
        ))}
      </GridStack>
    </div>
  )
}
