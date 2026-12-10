import { MetricTile, TILE_GRID } from '@/components/engines/EnginePanelPrimitives'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import { fmtInt, fmtVal, formatMibAsGb } from '@/lib/format'
import { EnginePanelBody } from './EnginePanelBody'
import { engineIdentity } from './engineLabel'
import { EnginePanelNotice } from './PanelNotice'
import { useEnginePanel } from './useEnginePanel'
import type { PanelContentProps } from '../panelRegistry'

/** Said under the tiles on a unified-memory host, where both allocations come
 *  out of the one pool the Memory panel shows. */
export const UNIFIED_EXPERTS_NOTE =
  'Unified memory: the GPU cache and the host-RAM copy are separate allocations from one pool, never summed.'

/**
 * Where a mixture-of-experts model keeps its routed experts: how many of them
 * its GPU expert cache holds, the GPU memory that cache takes, and the host RAM
 * their copy takes.
 *
 * The cache and the copy are two allocations, shown side by side and never
 * added up. On a unified-memory host (GB10) both come out of the one pool, so
 * the panel says so: neither figure is free of the other, and their sum is not
 * a size the model has.
 */
export function EngineExpertsPanel({ panel }: PanelContentProps) {
  const resolution = useEnginePanel(panel)
  // Above the early return: a hook after it would change the hook order once
  // the engine resolves.
  const unified = useLatestSnapshot()?.memory.is_unified ?? false
  if (resolution.status !== 'resolved' && resolution.status !== 'aggregate') {
    return <EnginePanelNotice resolution={resolution} />
  }

  const { metric } = resolution
  const total = metric('experts_total')

  return (
    <EnginePanelBody
      identity={engineIdentity(resolution)}
      tileRows={unified ? 2 : 1}
      tiles={
        <div className={`${TILE_GRID} grid-cols-3`}>
          <MetricTile
            label="On GPU"
            value={fmtInt(metric('experts_on_gpu'))}
            subline={total !== null ? `of ${fmtInt(total)} experts` : undefined}
          />
          <MetricTile
            label="GPU Cache"
            value={fmtVal(metric('expert_gpu_cache_mib'), formatMibAsGb)}
            unit="GB"
          />
          <MetricTile
            label="Host RAM"
            value={fmtVal(metric('expert_host_ram_mib'), formatMibAsGb)}
            unit="GB"
          />
          {unified && (
            <p className="col-span-3 text-[0.7em] text-zinc-500 leading-snug">
              {UNIFIED_EXPERTS_NOTE}
            </p>
          )}
        </div>
      }
    />
  )
}
