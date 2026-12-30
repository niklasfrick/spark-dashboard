import { describe, expect, it, vi } from 'vitest'
import {
  ALL_ENGINES_KEY,
  engineSeries,
  gpuSeries,
  MetricsHistoryStore,
  type EngineSeriesName,
} from '../lib/metricsHistoryStore'
import { engineKey } from '../lib/identity'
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
    engines?: EngineSnapshot[]
    gpu_events?: MetricsSnapshot['gpu_events']
  } = {},
): MetricsSnapshot {
  const { util = 11, temp = 40, engines = [], gpu_events = [] } = overrides
  return {
    timestamp_ms: ts,
    gpu: { ...GPU, utilization_percent: util, temperature_celsius: temp },
    cpu: { name: 'CPU', aggregate_percent: 25, per_core: [] },
    memory: {
      total_bytes: 128,
      display_total_bytes: 128,
      used_bytes: 64,
      available_bytes: 64,
      cached_bytes: 8,
      swap_total_bytes: 0,
      swap_used_bytes: 0,
      pressure_some_avg10_percent: 0,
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
      warming_up: false,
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
      expert_activity: null,
    },
    retained_since: null,
    recent_requests: [],
    deployment_mode: 'Native',
    gpu_indexes: [],
  }
}

describe('MetricsHistoryStore windowed reads', () => {
  it('returns more retained samples for a fifteen-minute window than a five-minute one', () => {
    const store = new MetricsHistoryStore()
    // 601 samples one second apart; the buffers retain all of them.
    for (let i = 1; i <= 601; i++) {
      store.ingest(makeSnapshot(i * 1000))
    }

    const fiveMin = store.getChartData('gpuUtil', '5m')
    const fifteenMin = store.getChartData('gpuUtil', '15m')
    // now − 300 s, inclusive, plus the 60 s a chart reads past its left edge.
    expect(fiveMin.length).toBe(361)
    expect(fifteenMin.length).toBe(601) // window exceeds retained history
    expect(fifteenMin.length).toBeGreaterThan(fiveMin.length)

    // The window applies to every series family the same way.
    expect(store.getChartData('gpu:0:gpuUtil', '15m').length).toBeGreaterThan(
      store.getChartData('gpu:0:gpuUtil', '5m').length,
    )

    // Omitting the window reads the default five minutes.
    expect(store.getChartData('gpuUtil')).toEqual(fiveMin)
  })

  it('holds the fifteen-minute window, and the margin read past it, at two samples a second', () => {
    const store = new MetricsHistoryStore()
    for (let i = 1; i <= 2_000; i++) store.ingest(makeSnapshot(i * 500))

    const fifteenMin = store.getChartData('gpuUtil', '15m')
    const cutoff = 2_000 * 500 - 900_000 - 60_000
    // The oldest sample held is the one just inside the cutoff.
    expect(fifteenMin[0].timestamp - cutoff).toBeGreaterThanOrEqual(0)
    expect(fifteenMin[0].timestamp - cutoff).toBeLessThanOrEqual(500)
  })

  it('windows engine series and events the same way', () => {
    const store = new MetricsHistoryStore()
    for (let i = 1; i <= 601; i++) {
      store.ingest(
        makeSnapshot(i * 1000, {
          engines: [makeEngine(i)],
          gpu_events:
            i % 60 === 0
              ? [{ timestamp_ms: i * 1000, gpu_index: 0, event_type: 'thermal', detail: `t${i}` }]
              : [],
        }),
      )
    }

    const engineSeries = 'Vllm-http://localhost:8000:tps'
    expect(store.getChartData(engineSeries, '15m').length).toBeGreaterThan(
      store.getChartData(engineSeries, '5m').length,
    )
    expect(store.getEvents('15m').length).toBeGreaterThan(store.getEvents('5m').length)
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
    expect(store.getChartData(engineSeries('tps', ALL_ENGINES_KEY), '15m')).toEqual([
      { timestamp: 1_000, value: 250 },
    ])
    // …with the per-engine series untouched beside it.
    expect(store.getChartData('Vllm-http://localhost:8000:tps', '15m')).toEqual([
      { timestamp: 1_000, value: 100 },
    ])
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

    expect(store.getChartData(engineSeries('tps', ALL_ENGINES_KEY), '15m')).toEqual([
      { timestamp: 1_000, value: 100 },
    ])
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
    expect(store.getChartData(engineSeries('activeRequests', ALL_ENGINES_KEY), '15m')).toEqual([
      { timestamp: 1_000, value: 4 },
    ])
  })
})

describe('MetricsHistoryStore engine poll rounds', () => {
  /** An engine at `tps` tok/s, read in the backend's poll round `round`. */
  const engineAt = (tps: number, round: number): EngineSnapshot => ({
    ...makeEngine(tps),
    sampled_at_ms: round,
  })
  const TPS = 'Vllm-http://localhost:8000:tps'

  it('charts a poll round once, however many snapshots carry it', () => {
    const store = new MetricsHistoryStore()
    // Snapshots every 500 ms; the second and the fourth carry the round before.
    store.ingest(makeSnapshot(1_000, { engines: [engineAt(100, 900)] }))
    store.ingest(makeSnapshot(1_500, { engines: [engineAt(100, 900)] }))
    store.ingest(makeSnapshot(2_000, { engines: [engineAt(120, 1_400)] }))
    store.ingest(makeSnapshot(2_500, { engines: [engineAt(120, 1_400)] }))
    store.ingest(makeSnapshot(3_000, { engines: [engineAt(90, 2_900)] }))

    expect(store.getChartData(TPS, '15m')).toEqual([
      { timestamp: 1_000, value: 100 },
      { timestamp: 2_000, value: 120 },
      { timestamp: 3_000, value: 90 },
    ])
    expect(
      store.getChartData(engineSeries('tps', ALL_ENGINES_KEY), '15m').map((p) => p.timestamp),
    ).toEqual([1_000, 2_000, 3_000])
    // The hardware series take every snapshot.
    expect(store.getChartData('gpuUtil', '15m')).toHaveLength(5)
  })

  it('does not notify an engine series for a round it already charted', () => {
    const store = new MetricsHistoryStore()
    const listener = vi.fn()
    store.subscribe(TPS, listener)
    store.ingest(makeSnapshot(1_000, { engines: [engineAt(100, 900)] }))
    store.ingest(makeSnapshot(1_500, { engines: [engineAt(100, 900)] }))
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('charts every snapshot from a backend that does not say the round', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1_000, { engines: [makeEngine(100)] }))
    store.ingest(makeSnapshot(2_000, { engines: [makeEngine(100)] }))
    expect(store.getChartData(TPS, '15m')).toHaveLength(2)
  })
})

describe('MetricsHistoryStore backfill', () => {
  it('opens on the history the backend kept, before any live snapshot', () => {
    const store = new MetricsHistoryStore()
    store.backfill([makeSnapshot(1_000, { util: 1 }), makeSnapshot(2_000, { util: 2 })])

    expect(store.getChartData('gpuUtil', '15m')).toEqual([
      { timestamp: 1_000, value: 1 },
      { timestamp: 2_000, value: 2 },
    ])
    expect(store.latest()?.timestamp_ms).toBe(2_000)
    expect(store.newestTimestamp()).toBe(2_000)

    store.ingest(makeSnapshot(3_000, { util: 3 }))
    expect(store.getChartData('gpuUtil', '15m').map((p) => p.value)).toEqual([1, 2, 3])
  })

  it('takes nothing twice when a reconnect’s history overlaps what it holds', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1_000, { util: 1 }))
    store.ingest(makeSnapshot(2_000, { util: 2 }))
    store.backfill([
      makeSnapshot(1_000, { util: 1 }),
      makeSnapshot(2_000, { util: 2 }),
      makeSnapshot(3_000, { util: 3 }),
    ])
    // The live stream then repeats the newest kept one, and an older one.
    store.ingest(makeSnapshot(3_000, { util: 3 }))
    store.ingest(makeSnapshot(2_500, { util: 9 }))

    expect(store.getChartData('gpuUtil', '15m')).toEqual([
      { timestamp: 1_000, value: 1 },
      { timestamp: 2_000, value: 2 },
      { timestamp: 3_000, value: 3 },
    ])
  })

  it('charts an engine round once across the history and the live stream', () => {
    const store = new MetricsHistoryStore()
    const engineAt = (round: number): EngineSnapshot => ({ ...makeEngine(50), sampled_at_ms: round })
    store.backfill([
      makeSnapshot(1_000, { engines: [engineAt(900)] }),
      makeSnapshot(1_500, { engines: [engineAt(900)] }),
    ])
    store.ingest(makeSnapshot(2_000, { engines: [engineAt(900)] }))
    store.ingest(makeSnapshot(2_500, { engines: [engineAt(2_400)] }))

    expect(
      store.getChartData('Vllm-http://localhost:8000:tps', '15m').map((p) => p.timestamp),
    ).toEqual([1_000, 2_500])
  })

  it('notifies each changed series once for a whole history', () => {
    const store = new MetricsHistoryStore()
    const series = vi.fn()
    const all = vi.fn()
    store.subscribe('gpuUtil', series)
    store.subscribeAll(all)
    store.backfill([makeSnapshot(1_000), makeSnapshot(2_000), makeSnapshot(3_000)])
    expect(series).toHaveBeenCalledTimes(1)
    expect(all).toHaveBeenCalledTimes(1)

    // A history with nothing new notifies nobody.
    store.backfill([makeSnapshot(2_000), makeSnapshot(3_000)])
    expect(all).toHaveBeenCalledTimes(1)
  })

  it('stores an event once whether it came in the history or live', () => {
    const store = new MetricsHistoryStore()
    const event = { timestamp_ms: 1_000, gpu_index: 0, event_type: 'thermal', detail: 'hot' }
    store.backfill([
      makeSnapshot(1_000, { gpu_events: [event] }),
      makeSnapshot(1_500, { gpu_events: [{ ...event, timestamp_ms: 1_500 }] }),
    ])
    store.ingest(makeSnapshot(2_000, { gpu_events: [{ ...event, timestamp_ms: 2_000 }] }))
    expect(store.getEvents('15m').map((e) => e.timestamp_ms)).toEqual([1_000])
  })
})

describe('MetricsHistoryStore per-series subscriptions', () => {
  it('notifies only the series a snapshot changed', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1000))

    const utilListener = vi.fn()
    const tempListener = vi.fn()
    store.subscribe('gpuUtil', utilListener)
    store.subscribe('gpuTemp', tempListener)
    const tempVersion = store.seriesVersion('gpuTemp')

    // Temperature is null: that series receives no sample this snapshot.
    store.ingest(makeSnapshot(2000, { util: 12, temp: null }))

    expect(utilListener).toHaveBeenCalledTimes(1)
    expect(tempListener).not.toHaveBeenCalled()
    expect(store.seriesVersion('gpuUtil')).toBeGreaterThan(0)
    expect(store.seriesVersion('gpuTemp')).toBe(tempVersion)
    expect(store.getChartData('gpuUtil').map((p) => p.value)).toEqual([11, 12])
    expect(store.getChartData('gpuTemp').map((p) => p.value)).toEqual([40])
  })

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
    expect(store.getChartData('gpuUtil').map((p) => p.value)).toEqual([11])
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

    expect(store.getChartData(gpuSeries('gpuUtil', 0, true)).map((p) => p.value)).toEqual([11])
    expect(store.getChartData(gpuSeries('gpuUtil', 0, false)).map((p) => p.value)).toEqual([11])
  })

  it('charts a GPU’s own memory and fan on both key shapes', () => {
    // The two series behind the GPU memory and GPU fan panels (#110), which
    // resolve their keys through `gpuSeries` like every other GPU panel.
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1000))

    // 6 of 24 bytes used, charted as the percentage the gauge shows.
    expect(store.getChartData('gpuMemory').map((p) => p.value)).toEqual([25])
    expect(store.getChartData(gpuSeries('gpuMemory', 0, true)).map((p) => p.value)).toEqual([25])
    expect(store.getChartData('gpuFan').map((p) => p.value)).toEqual([30])
    expect(store.getChartData(gpuSeries('gpuFan', 0, true)).map((p) => p.value)).toEqual([30])
  })

  it('charts a GPU’s PCIe traffic per direction on both key shapes', () => {
    // The two series behind the GPU PCIe panel (#98): bytes per second, kept
    // as the wire value so the I/O panel sums and formats them like network.
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1000))

    expect(store.getChartData('gpuPcieRx').map((p) => p.value)).toEqual([4096])
    expect(store.getChartData('gpuPcieTx').map((p) => p.value)).toEqual([2048])
    expect(store.getChartData(gpuSeries('gpuPcieRx', 0, true)).map((p) => p.value)).toEqual([4096])
    expect(store.getChartData(gpuSeries('gpuPcieTx', 0, true)).map((p) => p.value)).toEqual([2048])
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

describe('MetricsHistoryStore memory and per-core series', () => {
  /** A host with an uneven pair of cores and a GPU sharing its memory. */
  const host = (ts: number, load: number): MetricsSnapshot => {
    const snapshot = makeSnapshot(ts)
    return {
      ...snapshot,
      cpu: {
        ...snapshot.cpu,
        per_core: [
          { id: 0, usage_percent: load },
          { id: 7, usage_percent: 3 },
        ],
      },
      memory: { ...snapshot.memory, gpu_estimated_bytes: 24 },
    }
  }
  const values = (store: MetricsHistoryStore, key: string) =>
    store.getChartData(key, '15m').map((p) => p.value)

  it('charts each part of the memory pool, from the backend’s history on', () => {
    const store = new MetricsHistoryStore()
    store.backfill([host(1_000, 50)])
    store.ingest(host(2_000, 60))

    expect(values(store, 'memoryUsed')).toEqual([64, 64])
    expect(values(store, 'memoryGpu')).toEqual([24, 24])
    expect(values(store, 'memoryCpu')).toEqual([40, 40])
    expect(values(store, 'memoryCached')).toEqual([8, 8])
    expect(values(store, 'memoryFree')).toEqual([56, 56])
  })

  it('has no GPU part on a host that estimates none', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1_000))
    expect(store.getChartData('memoryGpu')).toEqual([])
  })

  it('charts each core under its own id, from the backend’s history on', () => {
    const store = new MetricsHistoryStore()
    store.backfill([host(1_000, 50)])
    store.ingest(host(2_000, 60))

    expect(values(store, 'cpuCore:0')).toEqual([50, 60])
    expect(values(store, 'cpuCore:7')).toEqual([3, 3])
    expect(values(store, 'cpuCore:1')).toEqual([])
  })

  it('notifies a core’s subscriber', () => {
    const store = new MetricsHistoryStore()
    const listener = vi.fn()
    store.subscribe('cpuCore:7', listener)
    store.ingest(host(1_000, 50))
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('MetricsHistoryStore speculative decoding and expert series', () => {
  it('charts them for the engine and for all models', () => {
    const engine = makeEngine(100)
    const store = new MetricsHistoryStore()
    store.ingest(
      makeSnapshot(1_000, {
        engines: [
          {
            ...engine,
            metrics: {
              ...engine.metrics!,
              spec_decode_draft_tokens_total: 100,
              spec_decode_accepted_tokens_total: 60,
              spec_decode_drafts_total: 40,
              spec_decode_acceptance_rate: 60,
              spec_decode_acceptance_rate_live: 55,
              spec_decode_mean_acceptance_length: 1.5,
              experts_total: 960,
              experts_on_gpu: 384,
              expert_gpu_cache_mib: 17_282,
              expert_host_ram_mib: 43_205,
            },
          },
        ],
      }),
    )

    for (const key of [engineKey(engine), ALL_ENGINES_KEY]) {
      const latest = (name: EngineSeriesName) =>
        store.getChartData(engineSeries(name, key), '15m').map((p) => p.value)
      expect(latest('specAcceptanceRate')).toEqual([60])
      expect(latest('specAcceptanceRateLive')).toEqual([55])
      expect(latest('specAcceptanceLength')).toEqual([1.5])
      expect(latest('expertsOnGpu')).toEqual([384])
      expect(latest('expertGpuCache')).toEqual([17_282])
      expect(latest('expertHostRam')).toEqual([43_205])
    }
  })
})

describe('a history held as it is', () => {
  it('gains nothing more, and keeps what the live one lets go of', () => {
    const store = new MetricsHistoryStore()
    const engine = makeEngine(100)
    const key = engineKey(engine)
    const read = (from: MetricsHistoryStore) =>
      ['gpuUtil', 'gpu:0:gpuUtil', engineSeries('tps', key)].map((series) =>
        from.getChartData(series, '15m').map(({ value }) => value),
      )
    store.ingest(makeSnapshot(1_000, { engines: [engine] }))
    const held = store.held()
    const before = read(held)
    expect(before).toEqual([[11], [11], [100]])

    // Longer than anything is kept.
    for (let i = 1; i <= 2_000; i++) {
      store.ingest(makeSnapshot(1_000 + i * 500, { util: 90, engines: [makeEngine(200)] }))
    }
    expect(read(held)).toEqual(before)
    expect(held.latest()?.timestamp_ms).toBe(1_000)
    expect(store.getChartData('gpuUtil', '15m').some(({ value }) => value === 11)).toBe(false)
  })

  it('tells its own readers nothing of what the live one takes in', () => {
    const store = new MetricsHistoryStore()
    store.ingest(makeSnapshot(1_000))
    const held = store.held()
    const listener = vi.fn()
    held.subscribeAll(listener)
    held.subscribe('gpuUtil', listener)
    const end = held.clock.settledAxisEnd()

    store.ingest(makeSnapshot(2_000))
    expect(listener).not.toHaveBeenCalled()
    expect(held.clock.settledAxisEnd()).toBe(end)
  })
})
