import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { usePanelSize } from '../panelFrame'
import { TABLE_ROW_PX, panelDensity } from './mode'
import { useWholeRows } from './useWholeRows'

export interface Column<Row> {
  head: string
  cell: (row: Row) => ReactNode
  /** Takes the width the others leave, and is cut short where that is not
   *  enough. One column of a table does. */
  fill?: boolean
  numeric?: boolean
  /** The panel width in px this column takes to be shown. */
  from?: number
}

/**
 * The body of a panel that lists things rather than plots a value: the GPU's
 * events, an engine's requests, the engines on the host, the models one holds.
 *
 * It scrolls rather than leaving rows out, because there is no smaller way to
 * draw an event that is still an event. The rows are neutral whatever they say:
 * they are what happened, not what is wrong now.
 */
export function PanelTable<Row>({
  label,
  columns,
  rows,
  rowKey,
  rowTitle,
  rowNote,
}: {
  /** What the rows are. The panel's own title says of which GPU or engine. */
  label: string
  columns: readonly Column<Row>[]
  rows: readonly Row[]
  rowKey: (row: Row, index: number) => string
  rowTitle?: (row: Row) => string | undefined
  /** What stands once in place of every numeric value of a row that has none. */
  rowNote?: (row: Row) => string | null
}) {
  const size = usePanelSize()
  const listRef = useWholeRows<HTMLDivElement>('tbody > tr')
  const density = panelDensity(size)
  const small = density === 'small'
  const shown = columns.filter(({ from = 0 }) => size.width === 0 || size.width >= from)

  return (
    // In the tab order, so its rows can be scrolled to from the keyboard.
    <div
      ref={listRef}
      role="group"
      aria-label={label}
      tabIndex={0}
      className="h-full min-h-0 overflow-y-auto focus-visible:-outline-offset-2"
    >
      <table className="w-full border-collapse text-left tabular-nums">
        <thead className={small ? 'sr-only' : 'sticky top-0 z-10 bg-panel text-xs text-ink-2'}>
          <tr>
            {shown.map(({ head, numeric }) => (
              <th
                key={head}
                scope="col"
                className={cn(
                  'pb-1 pl-3 font-normal whitespace-nowrap first:pl-0',
                  numeric && 'text-right',
                )}
              >
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const note = rowNote?.(row)
            const cells = note ? shown.filter(({ numeric }) => !numeric) : shown
            return (
              <tr
                key={rowKey(row, index)}
                title={rowTitle?.(row)}
                className={small ? undefined : 'border-t border-rule'}
                style={{ height: TABLE_ROW_PX[density] }}
              >
                {cells.map(({ head, cell, numeric, fill }) => (
                  <td
                    key={head}
                    className={cn(
                      'pl-3 whitespace-nowrap first:pl-0',
                      numeric && 'text-right',
                      fill && 'w-full max-w-0 truncate',
                    )}
                  >
                    {cell(row)}
                  </td>
                ))}
                {note && (
                  <td
                    colSpan={shown.length - cells.length}
                    className="pl-3 text-right text-xs whitespace-nowrap text-ink-2"
                  >
                    {note}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
