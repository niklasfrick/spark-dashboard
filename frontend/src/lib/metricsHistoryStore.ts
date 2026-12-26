import { CircularBuffer } from './circular-buffer'
import { DEFAULT_TIME_WINDOW } from './dashboard/schema'
import { aggregateEngineMetrics } from './engineAggregate'
import { engineKey, gpuIndexOf, snapshotGpus } from './identity'
import { LiveClock } from './liveClock'
import { gpuMemoryPercent, memoryParts } from './memorySplit'
import { firstFrom } from './samples'
import { TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'
import type { GpuEventData, InferenceRequestData, MetricsSnapshot } from '@/types/metrics'

export interface DataPoint {
  timestamp: number
  value: number
}

/** How far past its window a chart reads, so its line runs on past the left
 *  edge while it scrolls, and a sample ages out only once it is out of view:
 *  the longest slice of time drawn as one column, so that one never changes
 *  while a part of it is still to be seen. */
const CHART_READ_MARGIN_MS = 60_000
/** The backend's default interval between samples. */
const SAMPLE_INTERVAL_MS = 500
// 15 minutes, plus the read margin, at that interval or any slower one.
const BUFFER_CAPACITY = (900_000 + CHART_READ_MARGIN_MS) / SAMPLE_INTERVAL_MS
const EVENT_BUFFER_CAPACITY = 100
const REQUEST_BUFFER_CAPACITY = 50

const GPU_METRIC_KEYS = [
  'gpuUtil',
  'gpuTemp',
  'gpuPower',
  'gpuClockGraphics',
  'gpuMemory',
  'gpuFan',
  'gpuPcieRx',
  'gpuPcieTx',
] as const

/** The per-GPU series. */
export type GpuSeriesMetric = (typeof GPU_METRIC_KEYS)[number]

const HOST_METRIC_KEYS = [
  'cpuAggregate',
  'memoryUsed',
  'memoryGpu',
  'memoryCpu',
  'memoryCached',
  'memoryFree',
  'diskRead',
  'diskWrite',
  'networkRx',
  'networkTx',
] as const

/** The host-wide series. */
export type HostSeriesKey = (typeof HOST_METRIC_KEYS)[number]

type MetricKey = GpuSeriesMetric | HostSeriesKey

const SYSTEM_METRIC_KEYS: readonly MetricKey[] = [...GPU_METRIC_KEYS, ...HOST_METRIC_KEYS]

/** The series key of one CPU core's load. */
export type CoreSeriesKey = `cpuCore:${number}`

/**
 * The series key for one GPU's metric. Multi-GPU hosts read the
 * `gpu:<index>:<metric>` series; single-GPU hosts keep the legacy un-prefixed
 * keys so the pre-multi-GPU rendering stays byte-identical. One definition,
 * because the writer and every panel reading it must agree on it.
 */
export function gpuSeries(metric: GpuSeriesMetric, gpuIndex: number, multiGpu: boolean): string {
  return multiGpu ? `gpu:${gpuIndex}:${metric}` : metric
}

type EngineMetricsShape = NonNullable<MetricsSnapshot['engines'][number]['metrics']>

/**
 * Every engine series and where its sample comes from on a snapshot. The
 * buffer set is created from this table too, so the series names and the
 * field mapping cannot drift apart.
 */
const ENGINE_SERIES = [
  ['tps', (m) => m.tokens_per_sec],
  ['avgTps', (m) => m.avg_tokens_per_sec],
  ['perReqTps', (m) => m.per_request_tps],
  ['ttft', (m) => m.ttft_ms],
  ['kvCache', (m) => m.kv_cache_percent],
  ['prefixCacheHit', (m) => m.prefix_cache_hit_rate],
  ['e2eLatency', (m) => m.e2e_latency_ms],
  ['promptTps', (m) => m.prompt_tokens_per_sec],
  ['avgPromptTps', (m) => m.avg_prompt_tokens_per_sec],
  ['perReqPromptTps', (m) => m.per_request_prompt_tps],
  ['queueTime', (m) => m.queue_time_ms],
  ['interTokenLatency', (m) => m.inter_token_latency_ms],
  ['batchSize', (m) => m.avg_batch_size],
  ['ttftP50', (m) => m.ttft_percentiles?.p50_ms ?? null],
  ['ttftP95', (m) => m.ttft_percentiles?.p95_ms ?? null],
  ['ttftP99', (m) => m.ttft_percentiles?.p99_ms ?? null],
  ['itlP50', (m) => m.itl_percentiles?.p50_ms ?? null],
  ['itlP95', (m) => m.itl_percentiles?.p95_ms ?? null],
  ['itlP99', (m) => m.itl_percentiles?.p99_ms ?? null],
  ['e2eP50', (m) => m.e2e_percentiles?.p50_ms ?? null],
  ['e2eP95', (m) => m.e2e_percentiles?.p95_ms ?? null],
  ['e2eP99', (m) => m.e2e_percentiles?.p99_ms ?? null],
  ['tpot', (m) => m.tpot_ms],
  ['tpotP50', (m) => m.tpot_percentiles?.p50_ms ?? null],
  ['tpotP95', (m) => m.tpot_percentiles?.p95_ms ?? null],
  ['tpotP99', (m) => m.tpot_percentiles?.p99_ms ?? null],
  ['activeRequests', (m) => m.active_requests],
  ['queuedRequests', (m) => m.queued_requests],
  ['totalRequests', (m) => m.total_requests],
  ['specAcceptanceRate', (m) => m.spec_decode_acceptance_rate],
  ['specAcceptanceRateLive', (m) => m.spec_decode_acceptance_rate_live],
  ['specAcceptanceLength', (m) => m.spec_decode_mean_acceptance_length],
  ['expertsOnGpu', (m) => m.experts_on_gpu],
  ['expertGpuCache', (m) => m.expert_gpu_cache_mib],
  ['expertHostRam', (m) => m.expert_host_ram_mib],
] as const satisfies ReadonlyArray<readonly [string, (m: EngineMetricsShape) => number | null]>

/** The per-engine series, named by the table above so a panel cannot ask for
 *  one that is never ingested. */
export type EngineSeriesName = (typeof ENGINE_SERIES)[number][0]

/**
 * The series key for one engine's metric. `key` is an engine key as produced by
 * `engineKey()` — one definition, because the ingest side and every panel that
 * charts an engine must agree on it.
 */
export function engineSeries(name: EngineSeriesName, key: string): string {
  return `${key}:${name}`
}

/**
 * The engine-buffer key of the all-engines aggregate, ingested alongside the
 * per-engine series so a page configured for all models has history to chart.
 * Cannot collide with `engineKey()`, whose keys always start with the engine
 * type (`Vllm-…`).
 */
export const ALL_ENGINES_KEY = 'all-engines'

/** The series key of the event buffer, for subscriptions. */
export const EVENTS_SERIES = 'events'

/** The series key of one engine's request buffer (`requests` alone: all engines). */
export function requestsSeries(key?: string): string {
  return key ? `requests:${key}` : 'requests'
}

function createBuffers<K extends MetricKey>(
  keys: readonly K[],
): Record<K, CircularBuffer<DataPoint>> {
  const buffers = {} as Record<K, CircularBuffer<DataPoint>>
  for (const key of keys) {
    buffers[key] = new CircularBuffer<DataPoint>(BUFFER_CAPACITY)
  }
  return buffers
}

function createEngineBuffers(): Record<string, CircularBuffer<DataPoint>> {
  const buffers: Record<string, CircularBuffer<DataPoint>> = {}
  for (const [name] of ENGINE_SERIES) {
    buffers[name] = new CircularBuffer<DataPoint>(BUFFER_CAPACITY)
  }
  return buffers
}

function mapValues<K extends string, A, B>(record: Record<K, A>, map: (value: A) => B) {
  return Object.fromEntries(
    Object.entries<A>(record).map(([key, value]) => [key, map(value)]),
  ) as Record<K, B>
}

function copied<K extends string, T>(buffers: Record<K, CircularBuffer<T>>) {
  return mapValues(buffers, (buffer) => buffer.copy())
}

function extractGpuValue(gpu: MetricsSnapshot['gpu'], key: GpuSeriesMetric): number | null {
  switch (key) {
    case 'gpuUtil':
      return gpu.utilization_percent
    case 'gpuTemp':
      return gpu.temperature_celsius
    case 'gpuPower':
      return gpu.power_watts
    case 'gpuClockGraphics':
      return gpu.clock_graphics_mhz
    // Charted as a percentage of the device's own pool rather than as bytes:
    // it is the reading the gauge shows, and it keeps the series comparable
    // between GPUs of different sizes on one host.
    case 'gpuMemory':
      return gpuMemoryPercent(gpu)
    case 'gpuFan':
      return gpu.fan_speed_percent
    case 'gpuPcieRx':
      return gpu.pcie_rx_bytes_per_sec
    case 'gpuPcieTx':
      return gpu.pcie_tx_bytes_per_sec
  }
}

function extractValue(metrics: MetricsSnapshot, key: MetricKey): number | null {
  switch (key) {
    case 'gpuUtil':
    case 'gpuTemp':
    case 'gpuPower':
    case 'gpuClockGraphics':
    case 'gpuMemory':
    case 'gpuFan':
    case 'gpuPcieRx':
    case 'gpuPcieTx':
      return extractGpuValue(metrics.gpu, key)
    case 'cpuAggregate':
      return metrics.cpu.aggregate_percent
    case 'memoryUsed':
      return metrics.memory.used_bytes
    case 'memoryGpu':
      return memoryParts(metrics.memory).gpu
    case 'memoryCpu':
      return memoryParts(metrics.memory).cpu
    case 'memoryCached':
      return memoryParts(metrics.memory).cache
    case 'memoryFree':
      return memoryParts(metrics.memory).free
    case 'diskRead':
      return metrics.disk.read_bytes_per_sec
    case 'diskWrite':
      return metrics.disk.write_bytes_per_sec
    case 'networkRx':
      return metrics.network.rx_bytes_per_sec
    case 'networkTx':
      return metrics.network.tx_bytes_per_sec
  }
}

/**
 * The metrics history: every series the dashboard can chart, held in ring
 * buffers outside React, with per-series subscriptions.
 *
 * This is the external store behind React's `useSyncExternalStore`. Ingesting
 * a snapshot appends to whichever series carry a value and notifies only those
 * series' subscribers, so a panel subscribed to one series does not re-render
 * when a snapshot changes a different one. The previous shape — one global
 * version counter inside a hook — invalidated every consumer on every flush.
 *
 * Series keys are the vocabulary `getChartData` always accepted:
 * system series (`gpuUtil`), per-GPU series (`gpu:<index>:gpuUtil`), per-core
 * series (`cpuCore:<id>`), engine series (`<engineKey>:tps`), plus `events` and
 * `requests[:<engineKey>]`.
 *
 * Reads take a `TimeWindow`. The buffers retain the largest window (15 min);
 * the window is purely a read-side filter.
 */
export class MetricsHistoryStore {
  private buffers = createBuffers(SYSTEM_METRIC_KEYS)
  private gpuBuffers: Record<string, Record<GpuSeriesMetric, CircularBuffer<DataPoint>>> = {}
  private coreBuffers = new Map<string, CircularBuffer<DataPoint>>()
  private engineBuffers: Record<string, Record<string, CircularBuffer<DataPoint>>> = {}
  private eventBuffer = new CircularBuffer<GpuEventData>(EVENT_BUFFER_CAPACITY)
  /** The stored onset of each event still active in the last snapshot. */
  private activeEvents = new Map<string, GpuEventData>()
  private requestBuffers: Record<string, CircularBuffer<InferenceRequestData>> = {}
  /** The backend poll round each engine's series last took a sample from. */
  private engineRounds = new Map<string, number>()
  private lastTimestamp = 0
  private lastSnapshot: MetricsSnapshot | null = null
  private ingested = 0
  private versions = new Map<string, number>()
  private seriesListeners = new Map<string, Set<() => void>>()
  private allListeners = new Set<() => void>()
  /** Where "now" is on the charts' time axis, learned from when snapshots land. */
  readonly clock = new LiveClock()

  /**
   * Append a snapshot that just arrived to every series it carries a value
   * for, then notify the changed series' subscribers. A snapshot no newer than
   * the newest held is one the store has already (a reconnect's history
   * overlaps what came live), and is ignored. `receivedAt` is the page time it
   * landed, on `performance.now()`'s clock.
   */
  ingest(metrics: MetricsSnapshot, receivedAt = performance.now()): void {
    if (metrics.timestamp_ms <= this.lastTimestamp) return
    this.clock.observe(metrics.timestamp_ms, receivedAt)
    const changed = new Set<string>()
    this.append(metrics, changed)
    this.notify(changed)
  }

  /**
   * Fill in the snapshots the backend kept from before this page connected,
   * oldest first, so the charts open on the history they would have had
   * running all along. Like `ingest`, it skips what the store already holds.
   * They landed all at once, so they teach the clock how often samples come
   * but not when they arrive.
   */
  backfill(snapshots: MetricsSnapshot[]): void {
    const changed = new Set<string>()
    const timestamps: number[] = []
    for (const metrics of snapshots) {
      if (metrics.timestamp_ms <= this.lastTimestamp) continue
      this.append(metrics, changed)
      timestamps.push(metrics.timestamp_ms)
    }
    if (timestamps.length === 0) return
    this.clock.backfill(timestamps)
    this.notify(changed)
  }

  /**
   * The history as it is now, in a store that gains nothing more: what a page
   * being edited reads. A panel drawn another way in the middle of a session
   * then shows the same moment as the panels around it, however long it lasts.
   */
  held(): MetricsHistoryStore {
    return Object.assign(new MetricsHistoryStore(), this, {
      buffers: copied(this.buffers),
      gpuBuffers: mapValues(this.gpuBuffers, copied),
      coreBuffers: new Map(Array.from(this.coreBuffers, ([key, buffer]) => [key, buffer.copy()])),
      engineBuffers: mapValues(this.engineBuffers, copied),
      eventBuffer: this.eventBuffer.copy(),
      requestBuffers: copied(this.requestBuffers),
      versions: new Map(this.versions),
      seriesListeners: new Map(),
      allListeners: new Set(),
      clock: this.clock.copy(),
    })
  }

  /** The newest snapshot's timestamp, 0 before the first: what a reconnect
   *  asks the backend's history to start after. */
  newestTimestamp(): number {
    return this.lastTimestamp
  }

  private append(metrics: MetricsSnapshot, changed: Set<string>): void {
    this.lastTimestamp = metrics.timestamp_ms
    this.lastSnapshot = metrics
    const ts = metrics.timestamp_ms

    for (const key of SYSTEM_METRIC_KEYS) {
      const val = extractValue(metrics, key)
      if (val !== null) {
        this.buffers[key].push({ timestamp: ts, value: val })
        changed.add(key)
      }
    }

    for (const core of metrics.cpu.per_core) {
      const key: CoreSeriesKey = `cpuCore:${core.id}`
      let buffer = this.coreBuffers.get(key)
      if (!buffer) {
        buffer = new CircularBuffer<DataPoint>(BUFFER_CAPACITY)
        this.coreBuffers.set(key, buffer)
      }
      buffer.push({ timestamp: ts, value: core.usage_percent })
      changed.add(key)
    }

    for (const gpu of snapshotGpus(metrics)) {
      const gpuKey = String(gpuIndexOf(gpu))
      if (!this.gpuBuffers[gpuKey]) {
        this.gpuBuffers[gpuKey] = createBuffers(GPU_METRIC_KEYS)
      }
      const gb = this.gpuBuffers[gpuKey]
      for (const key of GPU_METRIC_KEYS) {
        const val = extractGpuValue(gpu, key)
        if (val !== null) {
          gb[key].push({ timestamp: ts, value: val })
          changed.add(`gpu:${gpuKey}:${key}`)
        }
      }
    }

    // The backend sends whatever engine poll round is newest on each of its
    // ticks, so a round can come twice; a repeat is not a new sample.
    let freshRound = false
    for (const engine of metrics.engines) {
      const key = engineKey(engine)
      const round = engine.sampled_at_ms
      if (round !== undefined && this.engineRounds.get(key) === round) continue
      if (round !== undefined) this.engineRounds.set(key, round)
      freshRound = true

      if (engine.metrics) {
        this.pushEngineSamples(key, engine.metrics, ts, changed)
      }

      if (engine.recent_requests && engine.recent_requests.length > 0) {
        if (!this.requestBuffers[key]) {
          this.requestBuffers[key] = new CircularBuffer<InferenceRequestData>(
            REQUEST_BUFFER_CAPACITY,
          )
        }
        for (const req of engine.recent_requests) {
          this.requestBuffers[key].push(req)
        }
        changed.add(requestsSeries(key))
        changed.add(requestsSeries())
      }
    }

    // The all-engines aggregate, as a series set of its own: a page configured
    // for all models charts history like any single engine's, and recomputing
    // fifteen minutes of sums at read time from N per-engine buffers would not
    // survive an engine's buffer starting later than another's.
    const aggregate = freshRound ? aggregateEngineMetrics(metrics.engines) : null
    if (aggregate) {
      this.pushEngineSamples(ALL_ENGINES_KEY, aggregate, ts, changed)
    }

    // The backend repeats an event every tick its reason holds; store only the
    // onset, so a long throttle cannot crowd older events out of the buffer.
    const active = new Map<string, GpuEventData>()
    for (const event of metrics.gpu_events ?? []) {
      const key = `${event.gpu_index ?? 0}:${event.event_type}:${event.detail}`
      if (active.has(key)) continue
      const onset = this.activeEvents.get(key)
      active.set(key, onset ?? event)
      if (onset) continue
      this.eventBuffer.push(event)
      changed.add(EVENTS_SERIES)
    }
    this.activeEvents = active
  }

  private notify(changed: Set<string>): void {
    this.ingested++
    for (const series of changed) {
      this.versions.set(series, (this.versions.get(series) ?? 0) + 1)
    }
    // Notify after all versions are bumped, so a listener that reads several
    // series during its re-render sees one consistent snapshot.
    for (const series of changed) {
      const listeners = this.seriesListeners.get(series)
      if (listeners) for (const listener of listeners) listener()
    }
    for (const listener of this.allListeners) listener()
  }

  /** Append one tick of engine-shaped metrics to the buffer set under `key` —
   *  a real engine's, or the all-engines aggregate, which is what the shared
   *  shape is for. */
  private pushEngineSamples(
    key: string,
    metrics: EngineMetricsShape,
    ts: number,
    changed: Set<string>,
  ): void {
    if (!this.engineBuffers[key]) {
      this.engineBuffers[key] = createEngineBuffers()
    }
    const eb = this.engineBuffers[key]
    for (const [name, sample] of ENGINE_SERIES) {
      const val = sample(metrics)
      if (val !== null) {
        eb[name].push({ timestamp: ts, value: val })
        changed.add(`${key}:${name}`)
      }
    }
  }

  /** Subscribe to one series. The listener fires when that series gains data. */
  subscribe(series: string, listener: () => void): () => void {
    let listeners = this.seriesListeners.get(series)
    if (!listeners) {
      listeners = new Set()
      this.seriesListeners.set(series, listeners)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /** Subscribe to every ingested snapshot — the whole-dashboard equivalent of
   *  the old global version counter, for consumers that read many series. */
  subscribeAll(listener: () => void): () => void {
    this.allListeners.add(listener)
    return () => {
      this.allListeners.delete(listener)
    }
  }

  /** Monotonic per-series counter; the `getSnapshot` for a series subscription. */
  seriesVersion(series: string): number {
    return this.versions.get(series) ?? 0
  }

  /** Count of ingests and backfills; the `getSnapshot` for `subscribeAll`. */
  ingestVersion(): number {
    return this.ingested
  }

  /**
   * The most recently ingested snapshot, for panels whose current-value
   * display (a gauge, a rate pair) needs more of the snapshot than any one
   * series carries. Null until the first snapshot arrives.
   */
  latest(): MetricsSnapshot | null {
    return this.lastSnapshot
  }

  private cutoff(window: TimeWindow): number {
    return this.lastTimestamp - TIME_WINDOW_SECONDS[window] * 1000
  }

  /** The buffer a series key names: a system series (`gpuUtil`), a per-GPU
   *  series (`gpu:<index>:gpuUtil`), a per-core series (`cpuCore:<id>`), or an
   *  engine series (`<engineKey>:tps`). */
  private resolveBuffer(metric: string): CircularBuffer<DataPoint> | undefined {
    const systemBuffer = this.buffers[metric as MetricKey]
    if (systemBuffer) return systemBuffer

    const coreBuffer = this.coreBuffers.get(metric)
    if (coreBuffer) return coreBuffer

    const gpuMatch = metric.match(
      /^gpu:(\d+):(gpuUtil|gpuTemp|gpuPower|gpuClockGraphics|gpuMemory|gpuFan|gpuPcieRx|gpuPcieTx)$/,
    )
    if (gpuMatch) {
      return this.gpuBuffers[gpuMatch[1]]?.[gpuMatch[2] as GpuSeriesMetric]
    }

    const colonIndex = metric.lastIndexOf(':')
    if (colonIndex > 0) {
      return this.engineBuffers[metric.substring(0, colonIndex)]?.[
        metric.substring(colonIndex + 1)
      ]
    }

    return undefined
  }

  getChartData(metric: string, window: TimeWindow = DEFAULT_TIME_WINDOW): DataPoint[] {
    const buffer = this.resolveBuffer(metric)
    if (!buffer) return []
    const cutoff = this.cutoff(window) - CHART_READ_MARGIN_MS
    const points = buffer.toArray()
    return points.slice(firstFrom(points, cutoff))
  }

  getEvents(window: TimeWindow = DEFAULT_TIME_WINDOW): GpuEventData[] {
    const cutoff = this.cutoff(window)
    // An onset older than the window stays listed while its event is still active.
    const active = new Set(this.activeEvents.values())
    return this.eventBuffer.toArray().filter((e) => e.timestamp_ms >= cutoff || active.has(e))
  }

  /** Recent requests, optionally narrowed to one engine. `key` is an engine
   *  key as produced by `engineKey()`; omit it for every engine's requests. */
  getRequests(key?: string, window: TimeWindow = DEFAULT_TIME_WINDOW): InferenceRequestData[] {
    const cutoff = this.cutoff(window)

    if (key) {
      const buf = this.requestBuffers[key]
      if (!buf) return []
      return buf.toArray().filter((r) => r.end_ms >= cutoff)
    }

    const all: InferenceRequestData[] = []
    for (const buf of Object.values(this.requestBuffers)) {
      for (const r of buf.toArray()) {
        if (r.end_ms >= cutoff) {
          all.push(r)
        }
      }
    }
    return all
  }
}
