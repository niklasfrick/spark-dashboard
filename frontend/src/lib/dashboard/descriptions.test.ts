import { describe, expect, it } from 'vitest'
import { metricGroupOf } from '@/lib/engineMetrics'
import { LATENCY_GROUPS, type LatencyDimension } from '@/lib/latencyMode'
import type { MetricGroup } from '@/types/metrics'
import { PANEL_DESCRIPTIONS, type EngineSource } from './descriptions'
import { offeredForms } from './forms'
import { panelBindingKind, panelMetricGroups } from './panels'
import { DASHBOARD_SCHEMA_VERSION } from './schema'

const entries = Object.entries(PANEL_DESCRIPTIONS)

/** Every group a source's figure can be reported in. */
function groupsOf(source: EngineSource): MetricGroup[] {
  if ('field' in source) return [metricGroupOf(source.field)]
  if ('latency' in source) return Object.values(LATENCY_GROUPS[source.latency])
  const latencies: LatencyDimension[] =
    source.goodput === 'combined' ? ['ttft', 'itl', 'e2e'] : [source.goodput]
  return latencies.map((latency) => LATENCY_GROUPS[latency].p99)
}

describe('the series ids', () => {
  it('are pinned, because saved documents hold them', () => {
    const ids = Object.fromEntries(entries.map(([type, d]) => [type, d.series.map((s) => s.id)]))

    // Changing these is a new version with a migration, not an edit here.
    expect(DASHBOARD_SCHEMA_VERSION).toBe(6)
    expect(ids).toEqual({
      'gpu-utilization': ['util'],
      'gpu-temperature': ['temp'],
      'gpu-power': ['power'],
      'gpu-clock': ['clock'],
      'gpu-memory': ['vram'],
      'gpu-fan': ['fan'],
      'gpu-pcie': ['rx', 'tx'],
      'cpu-utilization': ['cpu'],
      'cpu-cores': [],
      memory: ['used', 'gpu', 'cpu', 'cache', 'free', 'swap', 'pressure'],
      'disk-io': ['read', 'write'],
      'network-io': ['rx', 'tx'],
      'engine-prefill-throughput': ['live', 'avg', 'per-request', 'total'],
      'engine-decode-throughput': ['live', 'avg', 'per-request', 'total'],
      'engine-latency': ['ttft', 'queue', 'itl', 'tpot', 'e2e', 'batch'],
      'engine-slo-goodput': ['combined', 'ttft', 'itl', 'tpot', 'e2e'],
      'engine-requests': ['active', 'queued', 'total', 'swapped', 'preempted'],
      'engine-cache': ['kv', 'prefix-hit', 'prefix-queries'],
      'engine-spec-decode': [
        'acceptance',
        'acceptance-live',
        'accept-length',
        'accepted',
        'drafted',
      ],
      'engine-experts': ['on-gpu', 'gpu-cache', 'host-ram'],
    })
  })
})

describe('every description', () => {
  it('names and labels each series once', () => {
    for (const [type, { series }] of entries) {
      expect(new Set(series.map((s) => s.id)).size, type).toBe(series.length)
      expect(new Set(series.map((s) => s.label)).size, type).toBe(series.length)
    }
  })

  it('gives each of its series a color of its own', () => {
    for (const [type, { series }] of entries) {
      expect(new Set(series.map((s) => s.color)).size, type).toBe(series.length)
    }
  })

  it('builds its parts from series it has, all counted in one unit', () => {
    for (const [type, { series, parts }] of entries) {
      if (!parts) continue
      const ids = series.map((s) => s.id)
      expect(ids, type).toEqual(expect.arrayContaining([...parts.series]))
      const units = series.filter((s) => parts.series.includes(s.id)).map((s) => s.unit)
      expect(new Set(units).size, type).toBe(1)
    }
  })

  it('recommends a form its panel type offers', () => {
    for (const [type, { auto }] of entries) expect(offeredForms(type), type).toContain(auto)
  })

  it('reads what its panel type binds to', () => {
    const bound = { gpu: 'gpu', host: 'none', engine: 'engine' }
    for (const [type, { source }] of entries) expect(panelBindingKind(type), type).toBe(bound[source])
  })

  it('keeps no history of a running total, which would only plot as a ramp', () => {
    for (const [type, description] of entries) {
      if (description.source !== 'engine') continue
      for (const { id, source } of description.series) {
        if (!('field' in source) || !/_total$|^total_/.test(source.field)) continue
        expect(source, `${type} ${id}`).not.toHaveProperty('history')
      }
    }
  })

  it('judges only live values, since a retained one says nothing about now', () => {
    const judged = entries.flatMap(([type, { series }]) =>
      series.filter((s) => 'source' in s && s.limits).map(({ id }) => `${type} ${id}`),
    )
    // Each of these is a gauge of the engine's (ADR-0005). A retained figure
    // has `targets` at most.
    expect(judged).toEqual(['engine-requests swapped', 'engine-cache kv'])
  })

  it('shows exactly the metric groups its panel type declares', () => {
    for (const [type, description] of entries) {
      if (description.source !== 'engine') continue
      const shown = new Set(description.series.flatMap((s) => groupsOf(s.source)))
      // Shown on the Latency panel and left out of its groups on purpose: an
      // engine reporting only a batch size has no latency to show there.
      if (type === 'engine-latency') shown.delete('BatchSize')
      expect([...shown].sort(), type).toEqual([...panelMetricGroups(type)].sort())
    }
  })
})
