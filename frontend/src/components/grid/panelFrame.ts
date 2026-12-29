import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react'
import type { ElementSize } from '@/hooks/useElementSize'
import type { PanelForm } from '@/lib/dashboard/forms'
import type { Excursion } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import type { ProviderLogo } from '@/lib/providerLogo'
import type { HeaderFigures } from './panels/mode'

/** What a panel's content has its frame say above it. */
export interface PanelHeader {
  /** What the numbers are read from: the GPU, the disk, the model. */
  source: string | null
  /** The source with what it leaves out, for the hover. */
  sourceTitle?: string
  /** What else the source line says: "215 W peak", "of 8 slots". */
  detail?: string | null
  /** The target a retained value misses, in words, ahead of the source: news
   *  worth reading, and not a state. */
  verdict?: string | null
  logo?: ProviderLogo | null
  /** Why the source's name may be wrong. */
  warning?: string | null
  /** The values that stand beside the title, and how. */
  figures?: HeaderFigures
  readings?: readonly SeriesReading[]
  /** The mark each of several values wears: that of its line, or of its part
   *  of a stack. */
  keys?: 'line' | 'part'
  /** The panel shows more than one series, so a state names its own. */
  several?: boolean
  /** The readings outside their limits, worst first, as of `at`. None while the
   *  connection is lost. */
  excursions?: readonly Excursion[]
  at?: number
  /** The form drawn in this box. */
  form?: PanelForm
  /** The operator's form, while that one stands in for it, and what it lacks
   *  to be drawn. */
  insteadOf?: PanelForm | null
  lacks?: 'room' | 'data' | null
  /** How many series that has, where one of them alone would fit. */
  crowd?: number | null
  /** A token total is short because the box has no room for it in full. */
  totalsLackRoom?: boolean
  /** Controls belonging to this panel: the latency statistic, the objectives. */
  actions?: ReactNode
  /** Their width, in px: the value beside them is laid out for what they
   *  leave. */
  actionsWidth?: number
}

/**
 * How a panel's content and its frame talk to each other.
 *
 * The header belongs to the frame, but only the content knows what its binding
 * resolved to, so it reports upward. A frame that resolved bindings itself
 * would have to subscribe to every snapshot. The box goes the other way: the
 * panel's own size decides what the content draws and what the header holds,
 * and the frame is what measures it.
 *
 * Absent outside a frame: a panel rendered on its own in a spec reports to
 * nobody and has no measured box.
 */
export const PanelFrameContext = createContext<{
  size: ElementSize
  report: (header: PanelHeader | null) => void
} | null>(null)

const UNMEASURED: ElementSize = { width: 0, height: 0 }

/** The whole panel's box in px, 0 x 0 until it is measured. */
export function usePanelSize(): ElementSize {
  return useContext(PanelFrameContext)?.size ?? UNMEASURED
}

/**
 * Hands the frame its header. Before the paint, so the value above a plot and
 * the plot are always of the same snapshot. Call it above any early return,
 * with null while there is nothing to report.
 */
export function usePanelHeader(header: PanelHeader | null): void {
  const report = useContext(PanelFrameContext)?.report

  // On every render: a header is as new as the snapshot it was read off.
  useLayoutEffect(() => report?.(header))
  useLayoutEffect(() => () => report?.(null), [report])
}
