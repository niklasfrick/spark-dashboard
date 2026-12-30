import { expect, it, vi } from 'vitest'
import type { PanelDescription } from '@/lib/dashboard/descriptions'
import { FOLLOW } from '@/lib/dashboard/bindings'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { engineNames } from '@/lib/engineNames'
import { MetricsHistoryStore } from '@/lib/metricsHistoryStore'
import { ollamaEngine } from '@/test/ollama'
import { snapshotAt } from '@/test/snapshot'
import type { EngineMetrics, EngineSnapshot } from '@/types/metrics'
import { pageAlarms } from './pageAlarms'

// A panel with two values that have limits, which no panel type has today.
vi.mock('@/lib/dashboard/descriptions', async (original) => {
  const actual = await original<typeof import('@/lib/dashboard/descriptions')>()
  return {
    ...actual,
    panelDescription: (type: string): PanelDescription | undefined => {
      const description = actual.panelDescription(type)
      if (description?.source !== 'engine') return description
      const limits = { warning: 80, critical: 95 }
      return {
        ...description,
        series: description.series.map((s) => (s.id === 'prefix-hit' ? { ...s, limits } : s)),
      }
    },
  }
})

const panel = (id: string, series?: string[]): DashboardPanel => ({
  id,
  type: 'engine-cache',
  geometry: { x: 0, y: 0, w: 3, h: 3 },
  binding: FOLLOW,
  window: '5m',
  ...(series && { series }),
})

function alarmsOf(panels: DashboardPanel[], kv: number, prefixHit: number) {
  const store = new MetricsHistoryStore()
  const engine = ollamaEngine([], {
    engine_type: 'Vllm',
    model: { name: 'org/model' } as EngineSnapshot['model'],
    metric_groups: ['KvCache', 'PrefixCache'],
    metrics: { kv_cache_percent: kv, prefix_cache_hit_rate: prefixHit } as EngineMetrics,
  })
  const snapshots = Array.from({ length: 6 }, (_, i) => ({
    ...snapshotAt(1000 + i * 500),
    engines: [engine],
  }))
  for (const snapshot of snapshots) store.ingest(snapshot)
  return pageAlarms(panels, {
    store,
    snapshot: snapshots.at(-1)!,
    chosen: {},
    source: undefined,
    statistic: 'avg',
    names: engineNames([engine], true),
    rotating: false,
  }).map(({ panelId, label, value }) => `${panelId}: ${label} ${value}`)
}

it('lists a panel once, by the worst of its values', () => {
  expect(alarmsOf([panel('cache')], 75, 97)).toEqual(['cache: Prefix hit 97 %'])
  expect(alarmsOf([panel('cache')], 92, 85)).toEqual(['cache: KV cache 92 %'])
})

it('lists for a second panel what the first does not name', () => {
  expect(alarmsOf([panel('kv', ['kv']), panel('both')], 92, 85)).toEqual([
    'kv: KV cache 92 %',
    'both: Prefix hit 85 %',
  ])
})
