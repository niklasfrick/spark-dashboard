import { useMemo } from 'react'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import { usePageSelection } from '@/hooks/usePageSelection'
import { resolveGpuBinding, type PanelBinding } from '@/lib/dashboard/bindings'
import { pageSelection, type SelectedTargets } from '@/lib/dashboard/selection'
import { snapshotGpus } from '@/lib/identity'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import type { GpuMetrics, MetricsSnapshot } from '@/types/metrics'

export type GpuPanelResolution =
  /** No snapshot has arrived yet; there are no GPUs to resolve against. */
  | { status: 'waiting' }
  | { status: 'resolved'; gpu: GpuMetrics; multiGpu: boolean }
  | { status: 'missing'; requested: string }
  | { status: 'unselected' }
  | { status: 'unreadable' }

/**
 * What a GPU panel renders on this host: its binding resolved against the
 * latest snapshot's GPUs.
 *
 * A following panel resolves to the page-level GPU selection, which is the
 * primary GPU until the operator points the page somewhere else — so a page of
 * following panels moves to another GPU coherently, all at once.
 */
export function useGpuPanel(panel: DashboardPanel): GpuPanelResolution {
  const snapshot = useLatestSnapshot()
  const { chosen } = usePageSelection()

  return useMemo(
    () => resolveGpuPanel(panel.binding, snapshot, chosen),
    [panel.binding, snapshot, chosen],
  )
}

/** `useGpuPanel` against a snapshot and a page selection in hand. */
export function resolveGpuPanel(
  binding: PanelBinding,
  snapshot: MetricsSnapshot | null,
  chosen: SelectedTargets,
): GpuPanelResolution {
  if (!snapshot) return { status: 'waiting' }

  const gpus = snapshotGpus(snapshot)
  const resolution = resolveGpuBinding(binding, gpus, pageSelection(snapshot, chosen).gpuIndex)
  if (resolution.status !== 'resolved') return resolution

  return { status: 'resolved', gpu: resolution.target, multiGpu: gpus.length > 1 }
}
