import { TimeSeriesChart, type ChartSeries } from '@/components/charts/TimeSeriesChart'
import { AnimatedCounter } from '@/components/engines/AnimatedCounter'
import {
  KvBar,
  MetricTile,
  NotReported,
  TILE_GRID,
  TrendArrow,
} from '@/components/engines/EnginePanelPrimitives'
import { computeTrend } from '@/lib/engineStats'
import { formatCompactTokens } from '@/lib/format'
import { EnginePanelBody } from './EnginePanelBody'
import { engineIdentity } from './engineLabel'
import { EnginePanelNotice } from './PanelNotice'
import { useEnginePanel } from './useEnginePanel'
import type { PanelContentProps } from '../panelRegistry'

/**
 * How much of the engine's KV cache is in use, and how much of the prompt
 * traffic the prefix cache is answering.
 *
 * The two belong together: a KV cache filling up is what limits how many
 * requests an engine can hold, and prefix hits are what keep it from filling.
 * They are separate metric groups all the same, so an engine reporting one of
 * them gets that half of the panel, and the other half's tiles keep their slots
 * and say "not reported" — never a dash standing in for them (ADR-0004).
 */
export function EngineCachePanel({ panel }: PanelContentProps) {
  const resolution = useEnginePanel(panel)
  if (resolution.status !== 'resolved' && resolution.status !== 'aggregate') {
    return <EnginePanelNotice resolution={resolution} />
  }

  const { metric, series, reports } = resolution
  const kvCache = reports('KvCache')
  const prefixCache = reports('PrefixCache')
  const kvPercent = metric('kv_cache_percent')
  const prefixHit = metric('prefix_cache_hit_rate')
  const kvSeries = series('kvCache')

  const lines: Array<ChartSeries | null> = [
    kvCache ? { data: kvSeries, label: 'KV Cache', color: '#76B900' } : null,
    prefixCache ? { data: series('prefixCacheHit'), label: 'Prefix Hit', color: '#3b82f6' } : null,
  ]

  return (
    <EnginePanelBody
      identity={engineIdentity(resolution)}
      // The KV/prefix pair, then the query counter across the width.
      tileRows={2}
      tiles={
        <div className={`${TILE_GRID} grid-cols-2`}>
          <div role="group" aria-label="KV Cache" className="flex flex-col justify-center gap-[0.15em] min-w-0">
            <span className="text-[0.8em] font-medium text-zinc-400 uppercase tracking-wider truncate">
              KV Cache
            </span>
            {kvCache ? (
              <>
                <div className="flex items-baseline">
                  <span className="text-[1.7em] font-bold text-zinc-100 font-mono tabular-nums leading-none">
                    {kvPercent !== null ? Math.round(kvPercent) : '--'}
                  </span>
                  <span className="text-[0.72em] text-zinc-500 ml-[0.35em]">%</span>
                  {/* A filling cache is bad news, so the arrow's colours invert. */}
                  <TrendArrow trend={computeTrend(kvSeries)} invertColor />
                </div>
                {kvPercent !== null && <KvBar percent={kvPercent} />}
              </>
            ) : (
              <NotReported />
            )}
          </div>
          <MetricTile
            label="Prefix Hit"
            value={prefixHit !== null ? `${Math.round(prefixHit)}` : '--'}
            unit="%"
            notReported={!prefixCache}
          />
          <div
            role="group"
            aria-label="Prefix Queries"
            className="col-span-2 flex flex-col justify-center gap-[0.15em] min-w-0"
          >
            <span className="text-[0.8em] font-medium text-zinc-400 uppercase tracking-wider truncate">
              Prefix Queries
            </span>
            {prefixCache ? (
              <AnimatedCounter
                value={metric('prefix_cache_queries_total')}
                format={formatCompactTokens}
                className="text-[1.7em] font-bold text-zinc-100 font-mono tabular-nums leading-none"
              />
            ) : (
              <NotReported />
            )}
          </div>
        </div>
      }
      chart={
        <TimeSeriesChart
          window={panel.window}
          hideTooltipLabel
          series={lines.filter((line) => line !== null)}
          yDomain={[0, 100]}
          unit="%"
        />
      }
    />
  )
}
