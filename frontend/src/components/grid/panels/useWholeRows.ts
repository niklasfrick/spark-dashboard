import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * Ends a list that scrolls after the last of its `rows` that is whole: one cut
 * through the middle reads as a fault. Measured with each render, since a row
 * is as high as the words in it.
 */
export function useWholeRows<T extends HTMLElement>(rows: string): RefObject<T | null> {
  const ref = useRef<T | null>(null)
  useLayoutEffect(() => {
    const list = ref.current
    if (!list) return
    const at = list.scrollTop
    list.style.maxHeight = ''
    const { top, height } = list.getBoundingClientRect()
    const ends = [...list.querySelectorAll(rows)].map(
      (row) => row.getBoundingClientRect().bottom - top + list.scrollTop,
    )
    const whole = ends.filter((end) => end <= height + 0.5)
    if (whole.length > 0 && whole.length < ends.length) {
      list.style.maxHeight = `${Math.max(...whole)}px`
    }
    // Without its end it is higher, and one scrolled to the last row had to move.
    if (list.scrollTop !== at) list.scrollTop = at
  })
  return ref
}
