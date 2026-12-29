/**
 * The phone order: the order an operator gave a page's panels in the stacked
 * column.
 *
 * It is a list of panel ids and says nothing about cells, so whatever a phone
 * does to it leaves the desktop arrangement alone. A page without one is
 * stacked in reading order, and moving the panels back into that order takes the
 * list away again: "nobody arranged this column" and "it was put back" are the
 * same document.
 *
 * The list does not have to match the page. Panels come and go on a desktop,
 * which neither shows the order nor asks about it, so every reader here takes
 * the ids it knows and finds a place for the panels the list does not name.
 */

import type { PanelGeometry } from './grid'

/** What a panel's place in the column is derived from. */
interface PlacedPanel {
  id: string
  geometry: PanelGeometry
}

/** The panels as they are read on a desktop: by row, then across. */
export function readingOrder<T extends Pick<PlacedPanel, 'geometry'>>(panels: readonly T[]): T[] {
  return [...panels].sort(({ geometry: a }, { geometry: b }) => a.y - b.y || a.x - b.x)
}

/**
 * The panels as the stacked column shows them: in the phone order, or in
 * reading order while there is none.
 *
 * A panel the order does not name, such as one added on a desktop since, comes
 * right after the panel it follows in reading order, or first when it follows
 * none.
 */
export function columnOrder<T extends PlacedPanel>(
  panels: readonly T[],
  phoneOrder: readonly string[] | undefined,
): T[] {
  const reading = readingOrder(panels)
  if (!phoneOrder) return reading

  const byId = new Map(reading.map((panel) => [panel.id, panel]))
  const column = [...new Set(phoneOrder)].flatMap((id) => byId.get(id) ?? [])
  const named = new Set(column)
  reading.forEach((panel, turn) => {
    if (!named.has(panel)) column.splice(column.indexOf(reading[turn - 1]) + 1, 0, panel)
  })
  return column
}

/** The phone order with one panel moved to another place in the column, counted
 *  from zero. Undefined once that is the reading order again. */
export function moveInColumn(
  panels: readonly PlacedPanel[],
  phoneOrder: readonly string[] | undefined,
  panelId: string,
  to: number,
): string[] | undefined {
  const column = columnOrder(panels, phoneOrder).map(({ id }) => id)
  column.splice(to, 0, ...column.splice(column.indexOf(panelId), 1))
  return samePhoneOrder(column, readingOrder(panels).map(({ id }) => id)) ? undefined : column
}

/**
 * Reads a phone order against the panels it is of, from a stored document or
 * from an edit session that has removed some of them since: the ids the page
 * has, each once. Undefined when that leaves none.
 */
export function readPhoneOrder(
  raw: unknown,
  panels: readonly Pick<PlacedPanel, 'id'>[],
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const known = new Set<unknown>(panels.map(({ id }) => id))
  const order = [...new Set(raw)].filter((id): id is string => known.has(id))
  return order.length > 0 ? order : undefined
}

export function samePhoneOrder(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  return a?.length === b?.length && (a ?? []).every((id, turn) => id === b?.[turn])
}

/** Where a panel stands in the column, in px from its top. */
export interface ColumnBox {
  top: number
  height: number
}

/**
 * The place a panel lands in when it is let go `offset` px below where it stood.
 * It takes the place of a neighbour once its leading edge is past the middle of
 * that neighbour, so a low panel and a tall one change places at the same point
 * in either direction.
 */
export function landingPlace(boxes: readonly ColumnBox[], from: number, offset: number): number {
  const top = boxes[from].top + offset
  const bottom = top + boxes[from].height
  const middle = (box: ColumnBox) => box.top + box.height / 2
  const passedBelow = boxes.slice(from + 1).filter((box) => middle(box) < bottom).length
  const passedAbove = boxes.slice(0, from).filter((box) => middle(box) > top).length
  return from + passedBelow - passedAbove
}
