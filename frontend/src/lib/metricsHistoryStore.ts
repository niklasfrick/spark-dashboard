import { CircularBuffer } from './circular-buffer'
import { DEFAULT_TIME_WINDOW } from './dashboard/schema'
import { aggregateEngineMetrics } from './engineAggregate'
import { engineKey, gpuIndexOf, snapshotGpus } from './identity'
import { TIME_WINDOWS, TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'
import type { GpuEventData, InferenceRequestData, MetricsSnapshot } from '@/types/metrics'

export interface DataPoint {
  timestamp: number
  value: number
}

const EVENT_BUFFER_CAPACITY = 100
const REQUEST_BUFFER_CAPACITY = 50

// The chart's resolution and the accumulator's smoothing constants, moved
// from TimeSeriesChart: the store owns bucket truth now, and the constants
// travel with the algorithm they belong to.
const CHART_POINTS = 60
const ALPHA_UP = 0.5
const ALPHA_DOWN = 0.2

/** One chart row's bucket width: the window divided into CHART_POINTS. */
function bucketMsFor(window: TimeWindow): number {
  return (TIME_WINDOW_SECONDS[window] * 1000) / CHART_POINTS
}

/** One series' state at one window width. */
interface WidthState {
  /** The open bucket's live value: its own EMA once seeded, a carried
   *  value between divisions (or across a gap). Never null once state
   *  exists — state is created on the first non-null value. */
  acc: number
  /** Bucket index of the open bucket: floor(ts / bucketMs). */
  bucket: number
  /** False while `acc` is a carried value, not this bucket's own EMA. */
  seeded: boolean
  /** Closed buckets, oldest first, 60 deep (one slot of headroom: the
   *  chart draws the newest 59 plus the live edge). */
  slots: CircularBuffer<DataPoint>
}

/** All three widths of one series, fed unconditionally at ingest. */
type SeriesWidths = Record<TimeWindow, WidthState>

type MetricKey =
  | 'gpuUtil'
  | 'gpuTemp'
  | 'gpuPower'
  | 'gpuClockGraphics'
  | 'gpuMemory'
  | 'gpuFan'
  | 'gpuPcieRx'
  | 'gpuPcieTx'
  | 'cpuAggregate'
  | 'memoryUsedPercent'
  | 'diskRead'
  | 'diskWrite'
  | 'networkRx'
  | 'networkTx'

const SYSTEM_METRIC_KEYS: MetricKey[] = [
  'gpuUtil',
  'gpuTemp',
  'gpuPower',
  'gpuClockGraphics',
  'gpuMemory',
  'gpuFan',
  'gpuPcieRx',
  'gpuPcieTx',
  'cpuAggregate',
  'memoryUsedPercent',
  'diskRead',
  'diskWrite',
  'networkRx',
  'networkTx',
]

const GPU_METRIC_KEYS: MetricKey[] = [
  'gpuUtil',
  'gpuTemp',
  'gpuPower',
  'gpuClockGraphics',
  'gpuMemory',
  'gpuFan',
  'gpuPcieRx',
  'gpuPcieTx',
]

/** The per-GPU series. Narrower than `MetricKey`: only these exist per GPU. */
export type GpuSeriesMetric =
  | 'gpuUtil'
  | 'gpuTemp'
  | 'gpuPower'
  | 'gpuClockGraphics'
  | 'gpuMemory'
  | 'gpuFan'
  | 'gpuPcieRx'
  | 'gpuPcieTx'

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
 * Every engine series and where its sample comes from on a snapshot.
 * `pushEngineSamples` folds every entry in at ingest, so the series names
 * and the field mapping cannot drift apart.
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
 * The series key of the all-engines aggregate, ingested alongside the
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

function extractGpuValue(gpu: MetricsSnapshot['gpu'], key: MetricKey): number | null {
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
    default:
      return null
  }
}

/**
 * A GPU's used share of its own memory, 0–100. Null when the device reports
 * no pool — NVML answers `NotSupported` for the unified-memory SoCs, where the
 * host memory panel is the one that has the numbers.
 */
export function gpuMemoryPercent(gpu: MetricsSnapshot['gpu']): number | null {
  const { memory_used_bytes: used, memory_total_bytes: total } = gpu
  if (used === null || used === undefined || !total) return null
  return (used / total) * 100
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
    case 'memoryUsedPercent':
      return metrics.memory.total_bytes > 0
        ? (metrics.memory.used_bytes / metrics.memory.total_bytes) * 100
        : null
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
 * The metrics history store: every series the dashboard can chart, held in
 * ring buffers outside React, with per-series subscriptions.
 *
 * The store owns chart time. Each ingested snapshot advances every series'
 * accumulator and closes buckets on wall-clock divisions, so a chart's 60
 * points are *read*, never derived: getChartData returns 59 closed slots
 * plus the live accumulator, and the slide between divisions is a function
 * of the newest snapshot's timestamp alone.
 *
 * It deliberately does not retain raw sub-bucket samples or project at read
 * time — the projection that used to live in TimeSeriesChart moved here, and
 * its semantics (seed, upward-biased EMA, flat gap closes, back-fill) are
 * unchanged, only earlier.
 *
 * Do not "fix" these back:
 * - per-series slot timestamps: every closed slot's timestamp is its bucket
 *   boundary, identical across all series — sumSeries and mergeSeries align
 *   on it, and per-series stamps (the old "newest raw instant") tear both.
 * - a read-side projection: there is no raw history left to project.
 * - a wall-clock tick for the slide: the frame is anchored to the newest
 *   ingested timestamp alone; a counter drifts under a non-1s poll_interval
 *   (thoughts/02's lesson).
 * - "bucket" here means a wall-clock time bin, not a Prometheus histogram
 *   bucket (lib/slo.ts and friends); inferenceTimeline's timelineAxis
 *   answers the same-sounding question for bars on purpose differently.
 */
export class MetricsHistoryStore {
  private chartStates = new Map<string, SeriesWidths>()
  private eventBuffer = new CircularBuffer<GpuEventData>(EVENT_BUFFER_CAPACITY)
  /** The stored onset of each event still active in the last snapshot. */
  private activeEvents = new Map<string, GpuEventData>()
  private requestBuffers: Record<string, CircularBuffer<InferenceRequestData>> = {}
  private lastTimestamp = 0
  private lastSnapshot: MetricsSnapshot | null = null
  private ingested = 0
  private versions = new Map<string, number>()
  private seriesListeners = new Map<string, Set<() => void>>()
  private allListeners = new Set<() => void>()

  /**
   * Fold one snapshot into every series the store charts, then notify the
   * changed series' subscribers. Every series with state advances on every
   * snapshot — a null value leaves its accumulator alone but still closes
   * the open bucket flat — so the live edge rides the newest timestamp. A
   * snapshot with an already-seen timestamp is a re-render artifact, not new
   * data, and is ignored.
   */
  ingest(metrics: MetricsSnapshot): void {
    if (metrics.timestamp_ms === this.lastTimestamp) return
    this.lastTimestamp = metrics.timestamp_ms
    this.lastSnapshot = metrics

    const ts = metrics.timestamp_ms
    const changed = new Set<string>()

    for (const key of SYSTEM_METRIC_KEYS) {
      this.advance(key, ts, extractValue(metrics, key), changed)
    }

    for (const gpu of snapshotGpus(metrics)) {
      const gpuKey = String(gpuIndexOf(gpu))
      for (const key of GPU_METRIC_KEYS) {
        // Single-GPU hosts chart the bare system key (`gpuSeries()` returns
        // `gpuUtil`), which the loop above already advanced from the same
        // value — duplicate state, harmless, and it keeps the key vocabulary
        // the panels already use.
        this.advance(`gpu:${gpuKey}:${key}`, ts, extractGpuValue(gpu, key), changed)
      }
    }

    for (const engine of metrics.engines) {
      const key = engineKey(engine)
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
    // the aggregate at read time from N per-engine series would not survive an
    // engine's history starting later than another's.
    const aggregate = aggregateEngineMetrics(metrics.engines)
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

  /**
   * Fold one value into every width of one series. A series with no state
   * and no value stays stateless — nothing to slide, nothing drawn. A
   * snapshot whose bucket index advanced closes the open bucket (flat, with
   * the carried value, when the snapshot carried none) and every bucket the
   * snapshot skipped; the first sample of a bucket seeds the accumulator,
   * later ones EMA it, upward-biased. Every series with state bumps, even
   * when its value was null: the live edge rides the newest timestamp, so
   * its frame changed.
   */
  private advance(key: string, ts: number, value: number | null, changed: Set<string>): void {
    let widths = this.chartStates.get(key)
    if (value === null && !widths) return

    if (!widths) {
      widths = {} as SeriesWidths
      for (const w of TIME_WINDOWS) {
        widths[w] = {
          acc: value as number,
          bucket: Math.floor(ts / bucketMsFor(w)),
          seeded: true,
          slots: new CircularBuffer<DataPoint>(CHART_POINTS),
        }
      }
      this.chartStates.set(key, widths)
    }

    for (const w of TIME_WINDOWS) {
      const st = widths[w]
      const bucketMs = bucketMsFor(w)
      const bucket = Math.floor(ts / bucketMs)
      while (st.bucket < bucket) {
        st.slots.push({ timestamp: (st.bucket + 1) * bucketMs, value: st.acc })
        st.bucket++
        st.seeded = false
      }
      if (value !== null) {
        if (!st.seeded) {
          st.acc = value
          st.seeded = true
        } else {
          const alpha = value > st.acc ? ALPHA_UP : ALPHA_DOWN
          st.acc += alpha * (value - st.acc)
        }
      }
    }
    changed.add(key)
  }

  /** Fold one tick of engine-shaped metrics into every series under `key` —
   *  a real engine's, or the all-engines aggregate, which is what the shared
   *  shape is for. */
  private pushEngineSamples(
    key: string,
    metrics: EngineMetricsShape,
    ts: number,
    changed: Set<string>,
  ): void {
    for (const [name, sample] of ENGINE_SERIES) {
      this.advance(`${key}:${name}`, ts, sample(metrics), changed)
    }
  }

  /** Subscribe to one series. The listener fires when that series advances:
   *  every ingested snapshot once it has state, none before. */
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

  /** Count of ingested snapshots; the `getSnapshot` for `subscribeAll`. */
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

  /**
   * The event/request window filter, measured back from the newest ingested
   * snapshot. Chart reads do not pass through here: the buffer depth *is*
   * the window for them.
   */
  private cutoff(window: TimeWindow): number {
    return this.lastTimestamp - TIME_WINDOW_SECONDS[window] * 1000
  }

  /**
   * The series' chart rows: the newest 59 closed buckets plus the live
   * accumulator, back-filled to exactly 60 rows for a young series, empty
   * for a series that never carried a value. Closed-slot timestamps are
   * bucket boundaries — a pure function of bucket index and width, identical
   * across every series — and the live row's is the newest ingested
   * timestamp, so multi-series consumers (sumSeries, mergeSeries) align by
   * construction.
   */
  getChartData(metric: string, window: TimeWindow = DEFAULT_TIME_WINDOW): DataPoint[] {
    const widths = this.chartStates.get(metric)
    if (!widths) return []
    const st = widths[window]
    if (!st) return []
    const bucketMs = bucketMsFor(window)

    const closed = st.slots.toArray()
    const recent = closed.slice(Math.max(0, closed.length - (CHART_POINTS - 1)))
    const rows: DataPoint[] = []

    const backfill = CHART_POINTS - 1 - recent.length
    if (backfill > 0) {
      const firstValue = recent.length > 0 ? recent[0].value : st.acc
      for (let i = 0; i < backfill; i++) {
        const bucket = st.bucket - CHART_POINTS + 1 + i
        rows.push({ timestamp: (bucket + 1) * bucketMs, value: firstValue })
      }
    }

    rows.push(...recent)
    rows.push({ timestamp: this.lastTimestamp, value: st.acc })
    return rows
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
