import { describe, expect, it, vi } from 'vitest'
import {
  ALL_ENGINES_KEY,
  engineSeries,
  gpuMemoryPercent,
  gpuSeries,
  MetricsHistoryStore,
} from '../lib/metricsHistoryStore'
import { sumSeries } from '../lib/series'
import type { EngineSnapshot, GpuMetrics, MetricsSnapshot } from '../types/metrics'

/** The GPU the snapshots below carry, for the specs that read one field of it. */
const GPU: GpuMetrics = {
  index: 0,
  name: 'GPU 0',
  utilization_percent: 11,
  memory_total_bytes: 24,
  memory_used_bytes: 6,
  temperature_celsius: 40,
  power_watts: 100,
  power_limit_watts: 300,
  clock_graphics_mhz: 1800,
  clock_sm_mhz: 1800,
  clock_memory_mhz: 9000,
  fan_speed_percent: 30,
  pcie_rx_bytes_per_sec: 4096,
  pcie_tx_bytes_per_sec: 2048,
}

/** A snapshot at `ts` whose per-series values can be nulled out selectively. */
function makeSnapshot(
  ts: number,
  overrides: {
    util?: number | null
    temp?: number | null
    fan?: number | null
    engines?: EngineSnapshot[]
    gpu_events?: MetricsSnapshot['gpu_events']
  } = {},
): MetricsSnapshot {
  const { util = 11, temp = 40, fan = 30, engines = [], gpu_events = [] } = overrides
  return {
    timestamp_ms: ts,
    gpu: { ...GPU, utilization_percent: util, temperature_celsius: temp, fan_speed_percent: fan },
    cpu: { name: 'CPU', aggregate_percent: 25, per_core: [] },
    memory: {
      total_bytes: 128,
      display_total_bytes: 128,
      used_bytes: 64,
      available_bytes: 64,
      cached_bytes: 8,
      gpu_estimated_bytes: null,
      gpu_memory_total_bytes: null,
      gpu_memory_used_bytes: null,
      is_unified: false,
    },
    disk: { name: 'disk', read_bytes_per_sec: 1, write_bytes_per_sec: 2 },
    network: { name: 'net', rx_bytes_per_sec: 3, tx_bytes_per_sec: 4 },
    engines,
    gpu_events,
  }
}

/** A base timestamp aligned to every bucket width: divisible by 5000, 10000
 *  and 15000, so no spec has to reason about a snapshot landing mid-
 *  boundary at one width only. */
const T0 = 1700000010000

/** Ingest `n` snapshots `step` ms apart from `startTs`, carrying `valueAt(i)`
 *  as gpuUtil. */
function feed(
  store: MetricsHistoryStore,
  n: number,
  valueAt: (i: number) => number | null,
  startTs = T0,
  step = 1000,
): void {
  for (let i = 0; i < n; i++) {
    store.ingest(makeSnapshot(startTs + i * step, { util: valueAt(i) }))
  }
}

/** The accumulator the store's EMA produces over the values 0..n-1, recomputed
 *  here so a spec pins the algorithm, not a remembered number. */
function ema(n: number): number {
  let acc = 0
  for (let i = 1; i < n; i++) {
    acc += (i > acc ? 0.5 : 0.2) * (i - acc)
  }
  return acc
}

/** An engine whose only live series is tokens/sec; everything else is null. */
function makeEngine(tps: number | null): EngineSnapshot {
  return {
    engine_type: 'Vllm',
    endpoint: 'http://localhost:8000',
    status: { type: 'Running' },
    model: null,
    metrics: {
      tokens_per_sec: tps,
      avg_tokens_per_sec: null,
      per_request_tps: null,
      ttft_ms: null,
      active_requests: null,
      queued_requests: null,
      kv_cache_percent: null,
      kv_cache_is_estimated: false,
      total_requests: null,
      e2e_latency_ms: null,
      prompt_tokens_per_sec: null,
      avg_prompt_tokens_per_sec: null,
      per_request_prompt_tps: null,
      swapped_requests: null,
      prefix_cache_hit_rate: null,
      queue_time_ms: null,
      inter_token_latency_ms: null,
      preemptions_total: null,
      total_prompt_tokens: null,
      total_generation_tokens: null,
      prefix_cache_queries_total: null,
      avg_batch_size: null,
      ttft_percentiles: null,
      itl_percentiles: null,
      e2e_percentiles: null,
      ttft_goodput_pct: null,
      itl_goodput_pct: null,
      e2e_goodput_pct: null,
      ttft_buckets: null,
      itl_buckets: null,
      e2e_buckets: null,
      tpot_ms: null,
      tpot_percentiles: null,
      tpot_goodput_pct: null,
      tpot_buckets: null,
      spec_decode_draft_tokens_total: null,
      spec_decode_accepted_tokens_total: null,
      spec_decode_drafts_total: null,
      spec_decode_acceptance_rate: null,
      spec_decode_acceptance_rate_live: null,
      spec_decode_mean_acceptance_length: null,
      request_slots: null,
      experts_total: null,
      experts_on_gpu: null,
      expert_gpu_cache_mib: null,
      expert_host_ram_mib: null,
    },
    retained_since: null,
    recent_requests: [],
    deployment_mode: 'Native',
    gpu_indexes: [],
  }
}

describe('MetricsHistoryStore windowed reads', () => {
  it('omitting the window reads the default five minutes', () => {
    const store = new MetricsHistoryStore()
    feed(store, 120, (i) => i)
    expect(store.getChartData('gpuUtil')).toEqual(store.getChartData('gpuUtil', '5m'))
  })

  it('windows events by cutoff, a model the slot buffers do not share', () => {
    const store = new MetricsHistoryStore()
    for (let i = 1; i <= 601; i++) {
      store.ingest(
        makeSnapshot(i * 1000, {
          gpu_events:
            i % 60 === 0
              ? [{ timestamp_ms: i * 1000, gpu_index: 0, event_type: 'thermal', detail: `t${i}` }]
              : [],
        }),
      )
    }
    expect(store.getEvents('15m').length).toBeGreaterThan(store.getEvents('5m').length)
  })
})

describe('MetricsHistoryStore chart slots', () => {
  it('serves exactly 60 rows: the newest 59 closed buckets plus the live edge', () => {
    const store = new MetricsHistoryStore()
    // 600 samples at 1 Hz span 120 buckets; the slot buffer keeps 60 closed.
    feed(store, 600, (i) => i)

    const rows = store.getChartData('gpuUtil')
    expect(rows).toHaveLength(60)
    // The live row rides the newest ingested timestamp…
    expect(rows[59].timestamp).toBe(T0 + 599_000)
    // …and carries the open bucket's accumulator: bucket 119 holds samples
    // 595..599, seeded with 595 and EMA'd upward through the rest.
    let acc = 595
    for (const v of [596, 597, 598, 599]) acc += 0.5 * (v - acc)
    expect(rows[59].value).toBeCloseTo(acc, 10)
  })

  it('backs a young series up to 60 rows with its first value', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(T0 + 3000, { util: 42 }))

    const rows = store.getChartData('gpuUtil')
    expect(rows).toHaveLength(60)
    for (let i = 0; i < 59; i++) {
      expect(rows[i].value).toBe(42)
      if (i > 0) expect(rows[i].timestamp).toBeGreaterThan(rows[i - 1].timestamp)
    }
    // The back-fill ends where the open bucket starts: bucket -1's end is T0.
    expect(rows[58].timestamp).toBe(T0)
    expect(rows[59]).toEqual({ timestamp: T0 + 3000, value: 42 })
  })

  it('closes the open bucket on division and shifts every row left by one', () => {
    const store = new MetricsHistoryStore()
    feed(store, 5, (i) => 10 + i) // T0..T0+4000, all inside bucket 0
    const before = store.getChartData('gpuUtil')

    store.ingest(makeSnapshot(T0 + 5000, { util: 20 })) // exactly on the boundary
    const after = store.getChartData('gpuUtil')

    // Insert continuity: the frame at insert equals the frame at max slide —
    // the bucket that was live is now the newest closed slot, same value.
    expect(after[58]).toEqual({ timestamp: T0 + 5000, value: before[59].value })
    // The live row re-seeds with the new sample.
    expect(after[59]).toEqual({ timestamp: T0 + 5000, value: 20 })
  })

  it('stamps closed slots at bucket boundaries, identical across series', () => {
    const store = new MetricsHistoryStore()
    // gpuUtil every second; gpuFan only on even seconds — different null
    // patterns, one timestamp rule.
    for (let i = 0; i < 20; i++) {
      store.ingest(makeSnapshot(T0 + i * 1000, { util: i, fan: i % 2 === 0 ? i : null }))
    }

    const rowsA = store.getChartData('gpuUtil')
    const rowsB = store.getChartData('gpuFan')
    expect(rowsA).toHaveLength(60)
    expect(rowsB).toHaveLength(60)
    expect(rowsB.map((r) => r.timestamp)).toEqual(rowsA.map((r) => r.timestamp))

    // sumSeries aligns on timestamp: identical stamps make the sum exact.
    expect(sumSeries(rowsA, rowsB)).toHaveLength(60)
  })

  it('keeps the upward-biased accumulator: seeds with the first sample, climbs fast, falls slow', () => {
    const store = new MetricsHistoryStore()
    const values = [50, 9999, 60, 61, 62]
    values.forEach((v, i) => store.ingest(makeSnapshot(T0 + i * 100, { util: v })))

    let acc = values[0]
    for (const v of values.slice(1)) {
      acc += (v > acc ? 0.5 : 0.2) * (v - acc)
    }
    const mean = values.reduce((a, b) => a + b, 0) / values.length

    const live = store.getChartData('gpuUtil')[59]
    expect(live.value).toBeCloseTo(acc, 10)
    expect(live.value).toBeGreaterThan(mean) // biased upward…
    expect(live.value).toBeLessThan(9999) // …but not a peak picker
    expect(live.timestamp).toBe(T0 + 400) // the newest raw instant
  })

  it('appends inside the open bucket change only the live row', () => {
    const store = new MetricsHistoryStore()
    // Ends at T0+598000; bucket 119 holds samples 595..598 so far.
    feed(store, 599, (i) => i)
    const before = store.getChartData('gpuUtil')

    store.ingest(makeSnapshot(T0 + 599_000, { util: 600 })) // same bucket
    const after = store.getChartData('gpuUtil')

    for (let i = 0; i < 59; i++) {
      expect(after[i]).toEqual(before[i])
    }
    expect(after[59]).not.toEqual(before[59])
  })

  it('closes empty buckets flat across a gap', () => {
    const store = new MetricsHistoryStore()
    // 15 samples 20 s apart: each lands alone in its own 5 s bucket, with
    // three empty buckets between consecutive samples.
    feed(store, 15, (i) => i, T0, 20_000)

    const rows = store.getChartData('gpuUtil')
    expect(rows).toHaveLength(60)
    // 56 closed slots then the live edge; the four buckets between sample 0
    // and sample 1 close flat at consecutive boundaries, carrying its value.
    for (let k = 0; k < 4; k++) {
      expect(rows[3 + k]).toEqual({ timestamp: T0 + (k + 1) * 5000, value: 0 })
    }
    expect(rows[59]).toEqual({ timestamp: T0 + 14 * 20_000, value: 14 })
  })

  it('closes every skipped bucket after a long silence', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(T0, { util: 10 }))
    store.ingest(makeSnapshot(T0 + 30_000, { util: 20 }))

    const rows = store.getChartData('gpuUtil')
    expect(rows).toHaveLength(60)
    // Buckets 0..5 closed flat between the two samples, in order.
    for (let b = 0; b < 6; b++) {
      expect(rows[53 + b]).toEqual({ timestamp: T0 + (b + 1) * 5000, value: 10 })
    }
    expect(rows[59]).toEqual({ timestamp: T0 + 30_000, value: 20 })
  })

  it('holds independent state per window width', () => {
    const store = new MetricsHistoryStore()
    // T0..T0+6000: crosses the 5 s boundary, not the 10 s or 15 s one.
    feed(store, 7, (i) => i)

    const rows5 = store.getChartData('gpuUtil', '5m')
    expect(rows5[58]).toEqual({ timestamp: T0 + 5000, value: ema(5) })

    for (const w of ['10m', '15m'] as const) {
      const rows = store.getChartData('gpuUtil', w)
      expect(rows).toHaveLength(60)
      // No bucket closed at this width yet: every row is the one accumulator.
      expect(rows.every((r) => r.value === ema(7))).toBe(true)
    }
  })

  it('notifies every series with state on every ingest, even a null second', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(T0, { util: 11, temp: 40 }))

    const utilListener = vi.fn()
    const tempListener = vi.fn()
    store.subscribe('gpuUtil', utilListener)
    store.subscribe('gpuTemp', tempListener)
    const tempVersion = store.seriesVersion('gpuTemp')

    // A snapshot on the division carrying no temperature: gpuTemp's bucket
    // still closes flat, and its live edge still rides the newest timestamp.
    store.ingest(makeSnapshot(T0 + 5000, { util: 12, temp: null }))

    expect(utilListener).toHaveBeenCalledTimes(1)
    expect(tempListener).toHaveBeenCalledTimes(1)
    expect(store.seriesVersion('gpuTemp')).toBeGreaterThan(tempVersion)
    expect(store.getChartData('gpuTemp')[59]).toEqual({ timestamp: T0 + 5000, value: 40 })
  })

  it('creates no state for a series that never carries a value', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(T0, { fan: null }))

    expect(store.getChartData('gpuFan')).toEqual([])
    // A series that did carry a value reads as usual.
    expect(store.getChartData('gpuUtil')).toHaveLength(60)
  })
})

describe('MetricsHistoryStore GPU events', () => {
  it('stores onsets only, so a repeating event cannot crowd out an earlier one', () => {
    const store = new MetricsHistoryStore()
    const thermal = { timestamp_ms: 1000, gpu_index: 0, event_type: 'thermal', detail: 'hot' }
    store.ingest(makeSnapshot(1000, { gpu_events: [thermal] }))
    // Over five minutes of a power cap the backend reports on every tick.
    for (let i = 2; i <= 400; i++) {
      store.ingest(
        makeSnapshot(i * 1000, {
          gpu_events: [{ timestamp_ms: i * 1000, gpu_index: 0, event_type: 'throttle', detail: 'cap' }],
        }),
      )
    }

    const events = store.getEvents('15m')
    expect(events).toContainEqual(thermal)
    expect(events.filter((e) => e.event_type === 'throttle')).toHaveLength(1)
    // Still active, so its onset stays listed past the window's edge.
    expect(store.getEvents('5m').map((e) => e.event_type)).toEqual(['throttle'])
  })
})

describe('MetricsHistoryStore all-engines aggregate series', () => {
  it('ingests the combined series alongside the per-engine ones', () => {
    const store = new MetricsHistoryStore()
    store.ingest(
      makeSnapshot(1_000, {
        engines: [makeEngine(100), { ...makeEngine(150), endpoint: 'http://localhost:8001' }],
      }),
    )

    // The sum, under its own key — what a page configured for all models charts…
    expect(store.getChartData(engineSeries('tps', ALL_ENGINES_KEY), '15m').at(-1)).toEqual({
      timestamp: 1_000,
      value: 250,
    })
    // …with the per-engine series untouched beside it.
    expect(store.getChartData('Vllm-http://localhost:8000:tps', '15m').at(-1)).toEqual({
      timestamp: 1_000,
      value: 100,
    })
  })

  it('notifies a subscriber of the aggregate series', () => {
    const store = new MetricsHistoryStore()
    const listener = vi.fn()
    store.subscribe(engineSeries('tps', ALL_ENGINES_KEY), listener)

    store.ingest(makeSnapshot(1_000, { engines: [makeEngine(100)] }))

    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('ingests no aggregate sample when no engine is running', () => {
    const store = new MetricsHistoryStore()
    store.ingest(
      makeSnapshot(1_000, { engines: [{ ...makeEngine(100), status: { type: 'Stopped' } }] }),
    )

    expect(store.getChartData(engineSeries('tps', ALL_ENGINES_KEY), '15m')).toEqual([])
  })

  it('combines only the engines that report the series’ metric group', () => {
    // The second engine reports no throughput: its 50 is not part of the sum.
    const store = new MetricsHistoryStore()
    store.ingest(
      makeSnapshot(1_000, {
        engines: [
          makeEngine(100),
          { ...makeEngine(50), endpoint: 'http://localhost:8001', metric_groups: ['ActiveRequests'] },
        ],
      }),
    )

    expect(store.getChartData(engineSeries('tps', ALL_ENGINES_KEY), '15m').at(-1)).toEqual({
      timestamp: 1_000,
      value: 100,
    })
  })

  it('ingests no sample of a series no running engine reports', () => {
    const requestsOnly = (endpoint: string): EngineSnapshot => {
      const engine = makeEngine(100)
      return {
        ...engine,
        endpoint,
        metric_groups: ['ActiveRequests'],
        metrics: { ...engine.metrics!, active_requests: 2 },
      }
    }
    const store = new MetricsHistoryStore()
    store.ingest(
      makeSnapshot(1_000, {
        engines: [requestsOnly('http://localhost:8000'), requestsOnly('http://localhost:8001')],
      }),
    )

    // No gap filled with a zero for throughput nobody reports…
    expect(store.getChartData(engineSeries('tps', ALL_ENGINES_KEY), '15m')).toEqual([])
    // …while the requests they do report still chart.
    expect(
      store.getChartData(engineSeries('activeRequests', ALL_ENGINES_KEY), '15m').at(-1),
    ).toEqual({ timestamp: 1_000, value: 4 })
  })
})

describe('MetricsHistoryStore per-series subscriptions', () => {
  it('stops notifying after unsubscribe', () => {
    const store = new MetricsHistoryStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribe('gpuUtil', listener)
    store.ingest(makeSnapshot(1000))
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()
    store.ingest(makeSnapshot(2000))
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('ignores a snapshot with an already-ingested timestamp', () => {
    const store = new MetricsHistoryStore()
    const listener = vi.fn()
    store.subscribeAll(listener)
    store.ingest(makeSnapshot(1000))
    store.ingest(makeSnapshot(1000, { util: 99 }))

    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.getChartData('gpuUtil').at(-1)?.value).toBe(11)
  })

  it('notifies whole-store subscribers on every ingested snapshot', () => {
    const store = new MetricsHistoryStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribeAll(listener)
    const before = store.ingestVersion()

    store.ingest(makeSnapshot(1000))
    store.ingest(makeSnapshot(2000))
    expect(listener).toHaveBeenCalledTimes(2)
    expect(store.ingestVersion()).toBe(before + 2)

    unsubscribe()
    store.ingest(makeSnapshot(3000))
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('MetricsHistoryStore latest snapshot', () => {
  it('holds nothing before the first ingest and the newest snapshot after', () => {
    const store = new MetricsHistoryStore()
    expect(store.latest()).toBeNull()

    store.ingest(makeSnapshot(1000))
    store.ingest(makeSnapshot(2000, { util: 55 }))
    expect(store.latest()?.gpu.utilization_percent).toBe(55)
  })

  it('keeps the accepted snapshot when a duplicate timestamp is replayed', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1000))
    store.ingest(makeSnapshot(1000, { util: 99 }))

    expect(store.latest()?.gpu.utilization_percent).toBe(11)
  })
})

describe('gpuSeries', () => {
  it('prefixes the GPU index on multi-GPU hosts', () => {
    expect(gpuSeries('gpuUtil', 1, true)).toBe('gpu:1:gpuUtil')
  })

  it('keeps the legacy un-prefixed key on single-GPU hosts', () => {
    expect(gpuSeries('gpuTemp', 0, false)).toBe('gpuTemp')
  })

  it('names series the store actually resolves', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1000))

    expect(store.getChartData(gpuSeries('gpuUtil', 0, true)).at(-1)?.value).toBe(11)
    expect(store.getChartData(gpuSeries('gpuUtil', 0, false)).at(-1)?.value).toBe(11)
  })

  it('charts a GPU’s own memory and fan on both key shapes', () => {
    // The two series behind the GPU Memory and GPU Fan panels (#110), which
    // resolve their keys through `gpuSeries` like every other GPU panel.
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1000))

    // 6 of 24 bytes used, charted as the percentage the gauge shows.
    expect(store.getChartData('gpuMemory').at(-1)?.value).toBe(25)
    expect(store.getChartData(gpuSeries('gpuMemory', 0, true)).at(-1)?.value).toBe(25)
    expect(store.getChartData('gpuFan').at(-1)?.value).toBe(30)
    expect(store.getChartData(gpuSeries('gpuFan', 0, true)).at(-1)?.value).toBe(30)
  })

  it('charts a GPU’s PCIe traffic per direction on both key shapes', () => {
    // The two series behind the GPU PCIe panel (#98): bytes per second, kept
    // as the wire value so the I/O panel sums and formats them like network.
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1000))

    expect(store.getChartData('gpuPcieRx').at(-1)?.value).toBe(4096)
    expect(store.getChartData('gpuPcieTx').at(-1)?.value).toBe(2048)
    expect(store.getChartData(gpuSeries('gpuPcieRx', 0, true)).at(-1)?.value).toBe(4096)
    expect(store.getChartData(gpuSeries('gpuPcieTx', 0, true)).at(-1)?.value).toBe(2048)
  })

  it('leaves the PCIe series empty for a GPU with no link to report', () => {
    const store = new MetricsHistoryStore()
    store.ingest({
      ...makeSnapshot(1000),
      gpu: { ...GPU, pcie_rx_bytes_per_sec: null, pcie_tx_bytes_per_sec: null },
    })

    expect(store.getChartData('gpuPcieRx')).toEqual([])
    expect(store.getChartData('gpuPcieTx')).toEqual([])
  })
})

describe('gpuMemoryPercent', () => {
  it('is the used share of the device’s own pool', () => {
    expect(gpuMemoryPercent({ ...GPU, memory_used_bytes: 6, memory_total_bytes: 24 })).toBe(25)
  })

  it('is absent on a GPU that reports no pool of its own', () => {
    // The unified-memory SoCs: NVML answers NotSupported, and the host memory
    // panel is the one with the numbers. A zero here would be a lie.
    expect(gpuMemoryPercent({ ...GPU, memory_total_bytes: null })).toBeNull()
    expect(gpuMemoryPercent({ ...GPU, memory_used_bytes: null })).toBeNull()
    expect(gpuMemoryPercent({ ...GPU, memory_total_bytes: undefined })).toBeNull()
  })

  it('does not divide by a pool of zero bytes', () => {
    expect(gpuMemoryPercent({ ...GPU, memory_total_bytes: 0 })).toBeNull()
  })
})
