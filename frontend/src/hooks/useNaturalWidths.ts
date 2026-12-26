import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'
import { ROW_GAP } from '@/lib/fitRow'
import { useElementSize } from './useElementSize'

/**
 * The width of each item in a row at its own size, read off a hidden copy of
 * the whole row, and the width of that copy.
 *
 * Measuring the *visible* items instead would be circular: hiding one is what
 * removes its width, so the widths would depend on the answer they are the
 * input to, and the row would oscillate.
 */
export function useNaturalWidths(
  items: unknown,
): [RefObject<HTMLDivElement | null>, readonly number[], number] {
  const [rowRef, row] = useElementSize<HTMLDivElement>()
  const [widths, setWidths] = useState<readonly number[]>([])

  useLayoutEffect(() => {
    if (!rowRef.current) return
    const next = Array.from(rowRef.current.children, (child) => (child as HTMLElement).offsetWidth)
    setWidths((current) => (sameWidths(current, next) ? current : next))
    // The row's own width stands in for everything that can change an item's
    // width without changing the items, a font finishing loading most of all.
  }, [items, row.width, rowRef])

  return [rowRef, widths, row.width]
}

/**
 * The hidden copy. Out of flow and at its natural width, so it neither pushes
 * the real row around nor gets squeezed by it.
 */
export const NATURAL_ROW: CSSProperties = {
  position: 'absolute',
  left: 0,
  top: 0,
  display: 'flex',
  gap: ROW_GAP,
  width: 'max-content',
  visibility: 'hidden',
  pointerEvents: 'none',
}

function sameWidths(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((width, index) => width === b[index])
}
