import 'gridstack/dist/gridstack.css'
import './grid.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { flushSync } from 'react-dom'
import {
  GridStack,
  GridStackItem,
  type GridItemHTMLElement,
  type GridStackHandle,
  type GridStackNode,
  type GridStackOptions,
} from 'gridstack/dist/react'
import { useElementSize } from '@/hooks/useElementSize'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import {
  judgeDrop,
  overlaps,
  requestedCells,
  type Gesture,
  type LayoutChange,
} from '@/lib/dashboard/editing'
import { readGeometry, GRID_COLUMNS, GRID_MAX_ROWS, type PanelGeometry } from '@/lib/dashboard/grid'
import { columnOrder, readingOrder } from '@/lib/dashboard/phoneOrder'
import type { DashboardPage, DashboardPanel } from '@/lib/dashboard/schema'
import { PHONE } from './breakpoint'
import { arrangeColumn, dragInColumn, stepInColumn } from './column'
import { GridPanel } from './GridPanel'
import type { PanelEdits } from './PanelSettings'

/**
 * Row height until the container has been measured. jsdom never measures, so
 * this is also what every unit test runs on; the number itself is arbitrary
 * because the measured layout replaces it on the first ResizeObserver tick.
 */
const FALLBACK_CELL_HEIGHT = 80

/** DESIGN.md, "Phone": how tall a panel is in the column, in px. */
function stackedHeight({ type, geometry }: DashboardPanel): number {
  if (geometry.h === 1) return 116
  return type === 'engine-latency' || type === 'logs' ? 300 : 220
}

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
  /** On a phone: the named panel was moved to this place in the column, counted
   *  from zero. */
  onColumnMove: (panelId: string, to: number) => void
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
 * fills the space and never scrolls. On a phone the panels are one column and
 * the page scrolls instead, which is all in `grid.css`.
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
  const [containerRef, { height }] = useElementSize<HTMLDivElement>()
  const phone = useMediaQuery(PHONE)
  const measured = height > 0
  // The column is as tall as its panels, so on a phone its height says nothing
  // about rows.
  const cellHeight =
    measured && !phone ? Math.floor(height / GRID_MAX_ROWS) : FALLBACK_CELL_HEIGHT
  // The engine moves panels between cells, and the column has none: there a
  // panel changes its turn, which is this page's own business (`column.ts`).
  const draggable = Boolean(editing) && !phone
  const orderable = Boolean(editing) && phone

  // Sorted, because the engine adds the panels to the page in this order and it
  // is the order they are read and tabbed through in.
  const panels = useMemo(
    () => (phone ? columnOrder(page.panels, page.phoneOrder) : readingOrder(page.panels)),
    [phone, page.panels, page.phoneOrder],
  )

  // The wrapper hands the engine one panel at a time, and the engine refuses a
  // move that would push another panel past the last row, even one that is about
  // to move too. So a full page that changes as a whole, as on Discard, is laid
  // out here at once. The engine has no panels yet while the page opens. A page
  // stored with two panels on the same cells is left as the engine reflowed it:
  // loaded, the two would be drawn on top of each other.
  const gridRef = useRef<GridStackHandle>(null)
  useLayoutEffect(() => {
    const grid = gridRef.current?.getGrid()
    if (!grid?.engine.nodes.length) return
    const placed = new Map(grid.engine.nodes.map((node) => [node.id, readGeometry(node)]))
    const settled =
      placed.size === panels.length &&
      panels.every(({ id, geometry: { x, y, w, h } }) => {
        const at = placed.get(id)
        return at && at.x === x && at.y === y && at.w === w && at.h === h
      })
    const overlapping = panels.some((panel, index) =>
      panels.slice(index + 1).some((other) => overlaps(panel.geometry, other.geometry)),
    )
    if (!settled && !overlapping) grid.load(panels.map(({ id, geometry }) => ({ ...geometry, id })))
  }, [panels])

  // On a phone the elements are in the order of the column. The engine sorts them
  // by their cells after every change of its own, such as a panel that comes or
  // goes, so they are put back each time, before that is painted. A window that
  // widens has them in reading order again, and the engine keeps them there.
  const stacked = useRef(false)
  const columnElement = useCallback(
    () => containerRef.current?.querySelector<HTMLElement>('.grid-stack') ?? null,
    [containerRef],
  )
  useLayoutEffect(() => {
    const column = columnElement()
    if (!column) return
    const arrange = () => arrangeColumn(column, panels.map(({ id }) => id))
    if (phone || stacked.current) arrange()
    stacked.current = phone
    if (!phone) return
    const observer = new MutationObserver(arrange)
    observer.observe(column, { childList: true })
    return () => observer.disconnect()
  }, [phone, panels, columnElement])

  const onColumnMove = editing?.onColumnMove
  // At once, because whoever asks measures where that puts the panels.
  const moveInColumn = useCallback(
    (panelId: string, to: number) => flushSync(() => onColumnMove?.(panelId, to)),
    [onColumnMove],
  )
  useEffect(() => {
    const column = columnElement()
    if (orderable && column) return dragInColumn(column, moveInColumn)
  }, [orderable, moveInColumn, columnElement])

  const step = (panelId: string, to: number) => {
    const move = () => moveInColumn(panelId, to)
    const column = columnElement()
    if (column) stepInColumn(column, panelId, move)
    else move()
  }

  // Whether the grid animates yet: not until the measured row height has been
  // painted. The page arriving is not a layout change.
  //
  // The first frame is painted at the fallback row height, and the measured
  // one replaces it a frame later. Handed both in one options update, the
  // engine turns its transitions on first and only then sets the row height,
  // so every panel would grow and slide from the fallback to its fitted size
  // for 200ms, on every load and page switch, at any width.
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
      maxRow: GRID_MAX_ROWS,
      cellHeight,
      margin: 3,
      // Authored gaps are authored. Without floating, the engine compacts
      // everything upward on load and quietly rewrites the operator's layout.
      mode: 'float',
      staticGrid: !draggable,
      resizable: { handles: 'nw,ne,se,sw' },
      // No animation until the measured row height has been painted, which is
      // after the first paint (see `animated`). Until then the engine is placing
      // panels where the page starts rather than moving them: animated, every
      // panel would fly in from the top-left cell, and then grow into its row
      // height.
      animate: animated,
    }),
    [animated, cellHeight, draggable],
  )

  // The gesture under way: what it is doing, where the panel started, and where
  // the pointer was when it began.
  const gesture = useRef<{
    kind: Gesture
    before: PanelGeometry
    from: { x: number; y: number }
    /** Which way is larger: a panel pulled by its left edge grows leftwards. */
    outward: { x: 1 | -1; y: 1 | -1 }
  } | null>(null)

  const beginGesture = useCallback(
    (kind: Gesture) => (event: Event, element: GridItemHTMLElement) => {
      const node = element.gridstackNode
      const from = pointerAt(event)
      const box = element.getBoundingClientRect()
      gesture.current =
        node && from
          ? {
              kind,
              before: readGeometry(node),
              from,
              outward: {
                x: kind === 'resize' && from.x < box.left + box.width / 2 ? -1 : 1,
                y: kind === 'resize' && from.y < box.top + box.height / 2 ? -1 : 1,
              },
            }
          : null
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
        {
          dx: (to.x - attempt.from.x) * attempt.outward.x,
          dy: (to.y - attempt.from.y) * attempt.outward.y,
        },
        { width: grid.cellWidth(), height: grid.getCellHeight(true) },
      )

      if (judgeDrop(attempt.before, requested, readGeometry(node)) === 'out-of-room') {
        editing?.onOutOfRoom(String(node.id))
      }
    },
    [editing],
  )

  // The wrapper takes a removed panel off the engine but leaves its element in
  // the grid, empty and still covering the panel's cells: any panel later moved
  // under it could no longer be clicked there. It keeps the element for a panel
  // dragged between grids, which this page never does.
  const onRemoved = useCallback((_event: Event, nodes: GridStackNode[]) => {
    for (const node of nodes) node.el?.remove()
  }, [])

  // A panel put on the page can land anywhere in a column taller than the
  // screen. A frame later, once the engine has drawn it.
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
      editing?.onLayoutChange(
        nodes
          .filter((node) => node.id !== undefined)
          .map((node) => ({ id: String(node.id), geometry: readGeometry(node) })),
      )
    },
    [editing],
  )

  return (
    // Inline: the height is what the row height is computed from.
    <div ref={containerRef} data-orderable={orderable || undefined} style={{ height: '100%' }}>
      {/* No page selection of its own: the editor around the grid provides it,
          so every following panel here and the header's engine rotation share
          one. */}
      <GridStack
        ref={gridRef}
        options={options}
        onChange={draggable ? handleChange : undefined}
        onDragStart={draggable ? beginMove : undefined}
        onDragStop={draggable ? endGesture : undefined}
        onResizeStart={draggable ? beginResize : undefined}
        onResizeStop={draggable ? endGesture : undefined}
        onRemoved={onRemoved}
      >
        {panels.map((panel, turn) => (
          <GridStackItem key={panel.id} id={panel.id} options={panel.geometry}>
            <div
              className="grid-panel"
              style={{ '--stacked-height': `${stackedHeight(panel)}px` } as CSSProperties}
            >
              <GridPanel
                panel={panel}
                editing={Boolean(editing)}
                movable={draggable}
                turn={
                  orderable
                    ? { at: turn, of: panels.length, onStep: (to) => step(panel.id, to) }
                    : undefined
                }
                edits={chrome?.(panel.id)}
              />
            </div>
          </GridStackItem>
        ))}
      </GridStack>
    </div>
  )
}
