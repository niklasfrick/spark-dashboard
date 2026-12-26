import { useSyncExternalStore } from 'react'

/**
 * The reading line: one time, shown on every time chart on the page at once.
 *
 * Kept outside React, so moving it redraws the few marks that show it and not
 * the charts they lie on. There is one pointer and one focus, so there is one
 * line.
 */
export interface ReadingLine {
  /** The time read, in the snapshots' clock. */
  at: number
  /** The chart the operator is on, and which of its rows. */
  chart: string
  row: number
}

let line: ReadingLine | null = null
const listeners = new Set<() => void>()

export function setReadingLine(next: ReadingLine | null): void {
  if (line?.at === next?.at && line?.chart === next?.chart && line?.row === next?.row) return
  line = next
  for (const listener of listeners) listener()
}

/** Takes the line away if this chart is the one holding it. */
export function releaseReadingLine(chart: string): void {
  if (line?.chart === chart) setReadingLine(null)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const current = () => line

/** The line, while it lies within what a chart shows. */
export function useReadingLine(from: number): ReadingLine | null {
  const shown = useSyncExternalStore(subscribe, current)
  return shown && shown.at >= from ? shown : null
}
