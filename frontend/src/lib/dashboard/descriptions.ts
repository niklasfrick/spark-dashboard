/**
 * What each numeric panel type shows: its series, and what is known about each
 * one before any data arrives.
 *
 * Everything about how a panel can be drawn derives from here: which chart
 * types it offers (`forms.ts`), what its settings list, and what every form
 * draws (`readings.ts`). So none of them can disagree about what a panel holds.
 *
 * **The series ids are persisted**, in a panel's `series`. Renaming or removing
 * one is a migration. Adding one is additive and needs none.
 *
 * Reached from `schema.ts`, which the history store imports: import the store
 * for its types only, or the modules load in a cycle.
 */

import { formatGiB } from '@/lib/format'
import { gpuIndexOf } from '@/lib/identity'
import { gpuMemoryPercent, memoryParts, memoryUsedPercent } from '@/lib/memorySplit'
import { THRESHOLDS } from '@/lib/theme'
import type { EngineMetricReader, NumericEngineMetric } from '@/lib/engineMetrics'
import type { LatencyDimension, LatencyMode } from '@/lib/latencyMode'
import type {
  CoreSeriesKey,
  EngineSeriesName,
  GpuSeriesMetric,
  HostSeriesKey,
} from '@/lib/metricsHistoryStore'
import type { SloThresholds } from '@/lib/slo'
import type { GpuMetrics, MetricGroup, MetricsSnapshot } from '@/types/metrics'
import type { PANEL_TYPES, PanelType } from './panels'

/** What a value is counted in. Decides how it is written (`formatReading`) and,
 *  unless a series says otherwise, which others it shares a y-axis with. */
export type Unit =
  | 'percent'
  /** A percentage whose tenths matter: 99.4% goodput is not 100%. */
  | 'percent-tenths'
  | 'celsius'
  | 'watts'
  | 'mhz'
  | 'bytes'
  | 'bytes-per-sec'
  | 'mib'
  | 'tokens-per-sec'
  | 'tokens'
  | 'ms'
  | 'count'
  | 'per-step'
  | 'tokens-per-draft'

export interface Thresholds {
  warning: number
  critical: number
  /** Read against the value's share of full scale, in percent (GPU power). */
  of?: 'scale'
}

/** What a GPU panel reads. */
export interface GpuSubject {
  gpu: GpuMetrics
  multiGpu: boolean
}

/** What an engine panel reads: one engine, or every running one combined. */
export interface EngineSubject {
  metric: EngineMetricReader
  reports: (group: MetricGroup) => boolean
  /** The engine key the history is stored under, or `ALL_ENGINES_KEY`. */
  historyKey: string
  /** The dashboard's latency statistic (`useLatencyMode`). */
  statistic: LatencyMode
  /** The objectives goodput is read at (`useSloSettings`). */
  slo: SloThresholds
  /** How the panel names its target in a sentence. Null on a one-engine host. */
  label: string | null
  aggregate: boolean
}

/** What a form needs to know about a series before any data arrives. */
interface SeriesTraits {
  /** Unique within the panel type. Persisted in a panel's `series`. */
  id: string
  label: string
  unit: Unit
  /** The strip a trend form plots it in. Defaults to the unit. */
  plot?: string
  thresholds?: Thresholds
  /** Which way is good: colours the trend arrow, and `'higher'` turns the
   *  thresholds round. */
  better?: 'higher' | 'lower'
  /** Spans the row in the figure form. */
  headline?: true
  /** A running total: counts up between samples, never plotted. */
  counter?: true
  /** Shown only above zero, or to say it is not reported: the count appearing
   *  at all is the signal. */
  quietAtZero?: true
}

/** A series read off hardware: a GPU, or the host's snapshot. */
export interface HardwareSeries<S, H extends string> extends SeriesTraits {
  /** The current value. Null when the device has none. */
  read: (subject: S) => number | null
  /** Full scale: a constant, or read off the device (the power limit). */
  max?: number | ((subject: S) => number | null)
  /** The history series. Absent on a current-value-only series. */
  history?: H
  /** A line under the value: "24.0 GB / 48.0 GB". */
  detail?: (subject: S) => string | null
}

/** Where an engine series reads from. */
export type EngineSource =
  /** One numeric field. It is reported with the field's metric group. */
  | { field: NumericEngineMetric; history?: EngineSeriesName }
  /** The mean or a percentile of one latency, by the dashboard's statistic. */
  | { latency: LatencyDimension }
  /** Goodput of one latency at the operator's objective, or of the three that
   *  make up the combined figure. */
  | { goodput: LatencyDimension | 'combined' }

export interface EngineSeries extends SeriesTraits {
  source: EngineSource
  /** Full scale: a constant, or another field (`experts_total`). */
  max?: number | NumericEngineMetric
  detail?: (subject: EngineSubject) => string | null
}

/** One series per member of something the host has several of (CPU cores). */
export interface SeriesFamily {
  /** What the members are, as a list of them is named. */
  label: string
  unit: Unit
  max: number
  /** Cut points of the value bands cells and heatmap colour by. */
  bands: readonly number[]
  members: (snapshot: MetricsSnapshot) => readonly {
    id: string
    label: string
    value: number
    history: CoreSeriesKey
  }[]
}

interface DescriptionCommon<S> {
  /** How Automatic shares the box: a readout beside the plot, or figures above it. */
  arrangement: 'beside' | 'above'
  /** The plot Automatic draws. Absent means a line. */
  plot?: 'stacked'
  /** Series that add up to a whole. The stacked form stacks them, and they
   *  segment the gauge and the level of `of`. */
  parts?: { series: readonly string[]; of?: string; whole?: (subject: S) => number | null }
  /** A sentence in place of every form: the device lacks the sensor, the
   *  feature is not in use. */
  notice?: (subject: S) => string | null
  /** The hardware being read, for the title row. */
  device?: (subject: S) => string | null
}

export type GpuDescription = DescriptionCommon<GpuSubject> & {
  source: 'gpu'
  series: readonly HardwareSeries<GpuSubject, GpuSeriesMetric>[]
}
export type HostDescription = DescriptionCommon<MetricsSnapshot> & {
  source: 'host'
  series: readonly HardwareSeries<MetricsSnapshot, HostSeriesKey>[]
  family?: SeriesFamily
}
export type EngineDescription = DescriptionCommon<EngineSubject> & {
  source: 'engine'
  series: readonly EngineSeries[]
}
export type PanelDescription = GpuDescription | HostDescription | EngineDescription

/** A panel type that is drawn from a description. */
export type DescribedPanelType = {
  [K in PanelType]: (typeof PANEL_TYPES)[K] extends { bespoke: true } ? never : K
}[PanelType]

/** The GPU by name, and on a host with several by index too: two of a kind
 *  share a name, and the metric alone would not say whose numbers these are. */
function gpuDevice({ gpu, multiGpu }: GpuSubject): string | null {
  if (!multiGpu) return gpu.name
  return [`GPU ${gpuIndexOf(gpu)}`, gpu.name].filter(Boolean).join(' · ')
}

/** The two throughput panels are the same panel over different fields: prefill
 *  measures the prompt an engine is reading, decode the tokens it is writing. */
function throughput(phase: {
  live: EngineSource
  average: EngineSource
  perRequest: EngineSource
  total: EngineSource
  totalLabel: string
}): EngineDescription {
  return {
    source: 'engine',
    arrangement: 'above',
    series: [
      { id: 'live', label: 'Live', unit: 'tokens-per-sec', better: 'higher', source: phase.live },
      { id: 'avg', label: 'Avg', unit: 'tokens-per-sec', better: 'higher', source: phase.average },
      {
        id: 'per-request',
        label: 'Per-Req Avg',
        unit: 'tokens-per-sec',
        better: 'higher',
        source: phase.perRequest,
      },
      {
        id: 'total',
        label: phase.totalLabel,
        unit: 'tokens',
        counter: true,
        source: phase.total,
      },
    ],
  }
}

/** Nearly every request meeting its objective is the only good answer. */
const GOODPUT = {
  unit: 'percent-tenths',
  max: 100,
  better: 'higher',
  thresholds: { warning: 99, critical: 90 },
} as const

const ACCEPTANCE = {
  unit: 'percent',
  max: 100,
  better: 'higher',
  thresholds: { warning: 70, critical: 40 },
} as const

/** Both counts are signs of an engine under memory pressure, so any is bad. */
const PRESSURE = {
  unit: 'count',
  quietAtZero: true,
  thresholds: { warning: 1, critical: 1 },
} as const

/** One entry per numeric panel type. A type added to `PANEL_TYPES` does not
 *  compile until it is described here or marked `bespoke`. */
export const PANEL_DESCRIPTIONS: Record<DescribedPanelType, PanelDescription> = {
  'gpu-utilization': {
    source: 'gpu',
    arrangement: 'beside',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpu.utilization_percent === null ? 'This GPU does not report its utilization.' : null,
    series: [
      {
        id: 'util',
        label: 'GPU Util',
        unit: 'percent',
        max: 100,
        history: 'gpuUtil',
        read: ({ gpu }) => gpu.utilization_percent,
      },
    ],
  },
  'gpu-temperature': {
    source: 'gpu',
    arrangement: 'beside',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpu.temperature_celsius === null ? 'This GPU does not report its temperature.' : null,
    series: [
      {
        id: 'temp',
        label: 'GPU Temp',
        unit: 'celsius',
        max: 100,
        thresholds: THRESHOLDS.gpuTemp,
        history: 'gpuTemp',
        read: ({ gpu }) => gpu.temperature_celsius,
      },
    ],
  },
  'gpu-power': {
    source: 'gpu',
    arrangement: 'beside',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpu.power_watts === null ? 'This GPU does not report its power draw.' : null,
    series: [
      {
        id: 'power',
        label: 'GPU Power',
        unit: 'watts',
        // The limit, else the highest draw the server has seen, which the
        // detail names as the peak. A GPU with neither has no full scale.
        max: ({ gpu }) => gpu.power_limit_watts ?? gpu.power_peak_watts ?? null,
        detail: ({ gpu }) =>
          gpu.power_limit_watts === null && gpu.power_peak_watts
            ? `${Math.round(gpu.power_peak_watts)} W peak`
            : null,
        thresholds: { ...THRESHOLDS.gpuPower, of: 'scale' },
        history: 'gpuPower',
        read: ({ gpu }) => gpu.power_watts,
      },
    ],
  },
  'gpu-clock': {
    source: 'gpu',
    arrangement: 'beside',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpu.clock_graphics_mhz === null ? 'This GPU does not report its clock.' : null,
    series: [
      {
        id: 'clock',
        label: 'Graphics',
        unit: 'mhz',
        history: 'gpuClockGraphics',
        read: ({ gpu }) => gpu.clock_graphics_mhz,
      },
    ],
  },
  // The device's own pool, which a unified-memory machine does not report. The
  // host's `memory` panel is the one with that machine's numbers.
  'gpu-memory': {
    source: 'gpu',
    arrangement: 'beside',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpuMemoryPercent(gpu) === null ? 'This GPU does not report its own memory pool.' : null,
    series: [
      {
        id: 'vram',
        label: 'VRAM',
        unit: 'percent',
        max: 100,
        history: 'gpuMemory',
        read: ({ gpu }) => gpuMemoryPercent(gpu),
        // A percentage alone does not say whether the next model fits.
        detail: ({ gpu }) =>
          gpu.memory_used_bytes != null && gpu.memory_total_bytes
            ? `${formatGiB(gpu.memory_used_bytes, 1)} / ${formatGiB(gpu.memory_total_bytes, 1)}`
            : null,
      },
    ],
  },
  'gpu-fan': {
    source: 'gpu',
    arrangement: 'beside',
    device: gpuDevice,
    notice: ({ gpu }) => (gpu.fan_speed_percent === null ? 'This GPU has no fan to report.' : null),
    series: [
      // No thresholds: a fan at 100% is the cooling working, not a fault.
      {
        id: 'fan',
        label: 'Fan',
        unit: 'percent',
        max: 100,
        history: 'gpuFan',
        read: ({ gpu }) => gpu.fan_speed_percent,
      },
    ],
  },
  'gpu-pcie': {
    source: 'gpu',
    arrangement: 'beside',
    plot: 'stacked',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpu.pcie_rx_bytes_per_sec === null && gpu.pcie_tx_bytes_per_sec === null
        ? 'This GPU has no PCIe link to report.'
        : null,
    parts: { series: ['rx', 'tx'] },
    series: [
      {
        id: 'rx',
        label: 'RX',
        unit: 'bytes-per-sec',
        history: 'gpuPcieRx',
        read: ({ gpu }) => gpu.pcie_rx_bytes_per_sec,
      },
      {
        id: 'tx',
        label: 'TX',
        unit: 'bytes-per-sec',
        history: 'gpuPcieTx',
        read: ({ gpu }) => gpu.pcie_tx_bytes_per_sec,
      },
    ],
  },

  'cpu-utilization': {
    source: 'host',
    arrangement: 'beside',
    device: ({ cpu }) => cpu.name,
    series: [
      {
        id: 'cpu',
        label: 'CPU',
        unit: 'percent',
        max: 100,
        thresholds: THRESHOLDS.cpuUsage,
        history: 'cpuAggregate',
        read: ({ cpu }) => cpu.aggregate_percent,
      },
    ],
  },
  'cpu-cores': {
    source: 'host',
    arrangement: 'beside',
    device: ({ cpu }) => cpu.name,
    notice: ({ cpu }) =>
      cpu.per_core.length === 0 ? 'This host reports no per-core load.' : null,
    series: [],
    family: {
      label: 'CPU cores',
      unit: 'percent',
      max: 100,
      bands: [10, 40, 70, 90],
      members: ({ cpu }) =>
        cpu.per_core.map((core) => ({
          id: `core:${core.id}`,
          label: `Core ${core.id}`,
          value: core.usage_percent,
          history: `cpuCore:${core.id}`,
        })),
    },
  },
  memory: {
    source: 'host',
    arrangement: 'beside',
    // The pool's size is this panel's "which hardware": on a unified host it is
    // the one pool the GPU also draws from.
    device: ({ memory }) => {
      const pool = formatGiB(memory.display_total_bytes ?? memory.total_bytes)
      return memory.is_unified ? `${pool} Unified` : pool
    },
    parts: {
      series: ['gpu', 'cpu', 'cache'],
      of: 'used',
      whole: ({ memory }) => memory.total_bytes,
    },
    series: [
      {
        id: 'used',
        label: 'Used',
        unit: 'percent',
        max: 100,
        headline: true,
        history: 'memoryUsedPercent',
        read: ({ memory }) => memoryUsedPercent(memory),
      },
      {
        id: 'gpu',
        label: 'GPU',
        unit: 'bytes',
        history: 'memoryGpu',
        read: ({ memory }) => memoryParts(memory).gpu,
      },
      {
        id: 'cpu',
        label: 'CPU',
        unit: 'bytes',
        history: 'memoryCpu',
        read: ({ memory }) => memoryParts(memory).cpu,
      },
      {
        id: 'cache',
        label: 'Cache',
        unit: 'bytes',
        history: 'memoryCached',
        read: ({ memory }) => memoryParts(memory).cache,
      },
      {
        id: 'free',
        label: 'Free',
        unit: 'bytes',
        history: 'memoryFree',
        read: ({ memory }) => memoryParts(memory).free,
      },
    ],
  },
  'disk-io': {
    source: 'host',
    arrangement: 'beside',
    plot: 'stacked',
    device: ({ disk }) => disk.name,
    parts: { series: ['read', 'write'] },
    series: [
      {
        id: 'read',
        label: 'Read',
        unit: 'bytes-per-sec',
        history: 'diskRead',
        read: ({ disk }) => disk.read_bytes_per_sec,
      },
      {
        id: 'write',
        label: 'Write',
        unit: 'bytes-per-sec',
        history: 'diskWrite',
        read: ({ disk }) => disk.write_bytes_per_sec,
      },
    ],
  },
  'network-io': {
    source: 'host',
    arrangement: 'beside',
    plot: 'stacked',
    device: ({ network }) => network.name,
    parts: { series: ['rx', 'tx'] },
    series: [
      {
        id: 'rx',
        label: 'RX',
        unit: 'bytes-per-sec',
        history: 'networkRx',
        read: ({ network }) => network.rx_bytes_per_sec,
      },
      {
        id: 'tx',
        label: 'TX',
        unit: 'bytes-per-sec',
        history: 'networkTx',
        read: ({ network }) => network.tx_bytes_per_sec,
      },
    ],
  },

  'engine-prefill-throughput': throughput({
    live: { field: 'prompt_tokens_per_sec', history: 'promptTps' },
    average: { field: 'avg_prompt_tokens_per_sec', history: 'avgPromptTps' },
    perRequest: { field: 'per_request_prompt_tps', history: 'perReqPromptTps' },
    total: { field: 'total_prompt_tokens' },
    totalLabel: 'Processed',
  }),
  'engine-decode-throughput': throughput({
    live: { field: 'tokens_per_sec', history: 'tps' },
    average: { field: 'avg_tokens_per_sec', history: 'avgTps' },
    perRequest: { field: 'per_request_tps', history: 'perReqTps' },
    total: { field: 'total_generation_tokens' },
    totalLabel: 'Generated',
  }),
  // Three strips of milliseconds, by magnitude: a wait is hundreds, a token
  // tens or fewer, a whole request thousands. On one axis the largest would
  // flatten the rest.
  'engine-latency': {
    source: 'engine',
    arrangement: 'above',
    series: [
      {
        id: 'ttft',
        label: 'TTFT',
        unit: 'ms',
        plot: 'wait',
        better: 'lower',
        source: { latency: 'ttft' },
      },
      {
        id: 'queue',
        label: 'Queue',
        unit: 'ms',
        plot: 'wait',
        better: 'lower',
        source: { field: 'queue_time_ms', history: 'queueTime' },
      },
      {
        id: 'itl',
        label: 'ITL',
        unit: 'ms',
        plot: 'token',
        better: 'lower',
        source: { latency: 'itl' },
      },
      {
        id: 'tpot',
        label: 'TPOT',
        unit: 'ms',
        plot: 'token',
        better: 'lower',
        source: { latency: 'tpot' },
      },
      {
        id: 'e2e',
        label: 'E2E',
        unit: 'ms',
        plot: 'e2e',
        better: 'lower',
        source: { latency: 'e2e' },
      },
      {
        id: 'batch',
        label: 'Batch',
        unit: 'per-step',
        better: 'higher',
        source: { field: 'avg_batch_size', history: 'batchSize' },
      },
    ],
  },
  // No history: goodput is recomputed at objectives the operator can change, so
  // a series sampled as it arrives would hold figures read at old ones.
  'engine-slo-goodput': {
    source: 'engine',
    arrangement: 'above',
    series: [
      {
        ...GOODPUT,
        id: 'combined',
        label: 'Combined',
        headline: true,
        source: { goodput: 'combined' },
      },
      { ...GOODPUT, id: 'ttft', label: 'TTFT', source: { goodput: 'ttft' } },
      { ...GOODPUT, id: 'itl', label: 'ITL', source: { goodput: 'itl' } },
      { ...GOODPUT, id: 'tpot', label: 'TPOT', source: { goodput: 'tpot' } },
      { ...GOODPUT, id: 'e2e', label: 'E2E', source: { goodput: 'e2e' } },
    ],
  },
  'engine-requests': {
    source: 'engine',
    arrangement: 'above',
    parts: { series: ['active', 'queued'] },
    series: [
      {
        id: 'active',
        label: 'Active',
        unit: 'count',
        plot: 'in-flight',
        source: { field: 'active_requests', history: 'activeRequests' },
        detail: ({ metric, reports }) => {
          const slots = reports('RequestSlots') ? metric('request_slots') : null
          return slots === null ? null : `of ${Math.round(slots)} slots`
        },
      },
      {
        id: 'queued',
        label: 'Queued',
        unit: 'count',
        plot: 'in-flight',
        source: { field: 'queued_requests', history: 'queuedRequests' },
      },
      // The retained total keeps climbing, so it would flatten the two live
      // counts on their axis.
      {
        id: 'total',
        label: 'Total',
        unit: 'count',
        plot: 'served',
        source: { field: 'total_requests', history: 'totalRequests' },
      },
      { ...PRESSURE, id: 'swapped', label: 'Swapped', source: { field: 'swapped_requests' } },
      {
        ...PRESSURE,
        id: 'preempted',
        label: 'Preempt',
        counter: true,
        source: { field: 'preemptions_total' },
      },
    ],
  },
  'engine-cache': {
    source: 'engine',
    arrangement: 'above',
    series: [
      {
        id: 'kv',
        label: 'KV Cache',
        unit: 'percent',
        max: 100,
        thresholds: THRESHOLDS.kvCache,
        better: 'lower',
        source: { field: 'kv_cache_percent', history: 'kvCache' },
      },
      {
        id: 'prefix-hit',
        label: 'Prefix Hit',
        unit: 'percent',
        max: 100,
        source: { field: 'prefix_cache_hit_rate', history: 'prefixCacheHit' },
      },
      {
        id: 'prefix-queries',
        label: 'Prefix Queries',
        unit: 'tokens',
        counter: true,
        source: { field: 'prefix_cache_queries_total' },
      },
    ],
  },
  'engine-spec-decode': {
    source: 'engine',
    arrangement: 'above',
    notice: specDecodeNotice,
    series: [
      {
        ...ACCEPTANCE,
        id: 'acceptance',
        label: 'TAR',
        source: { field: 'spec_decode_acceptance_rate', history: 'specAcceptanceRate' },
      },
      {
        ...ACCEPTANCE,
        id: 'acceptance-live',
        label: 'TAR live',
        source: { field: 'spec_decode_acceptance_rate_live', history: 'specAcceptanceRateLive' },
      },
      {
        id: 'accept-length',
        label: 'Accept Len',
        unit: 'tokens-per-draft',
        better: 'higher',
        source: { field: 'spec_decode_mean_acceptance_length', history: 'specAcceptanceLength' },
      },
      {
        id: 'accepted',
        label: 'Accepted',
        unit: 'tokens',
        counter: true,
        source: { field: 'spec_decode_accepted_tokens_total' },
      },
      {
        id: 'drafted',
        label: 'Draft',
        unit: 'tokens',
        counter: true,
        source: { field: 'spec_decode_draft_tokens_total' },
      },
    ],
  },
  // The GPU cache and the host-RAM copy are separate allocations, never summed
  // (ADR-0004), so they are not `parts` of anything.
  'engine-experts': {
    source: 'engine',
    arrangement: 'above',
    series: [
      {
        id: 'on-gpu',
        label: 'On GPU',
        unit: 'count',
        max: 'experts_total',
        source: { field: 'experts_on_gpu', history: 'expertsOnGpu' },
        detail: ({ metric }) => {
          const total = metric('experts_total')
          return total === null ? null : `of ${Math.round(total)} experts`
        },
      },
      {
        id: 'gpu-cache',
        label: 'GPU Cache',
        unit: 'mib',
        source: { field: 'expert_gpu_cache_mib', history: 'expertGpuCache' },
      },
      {
        id: 'host-ram',
        label: 'Host RAM',
        unit: 'mib',
        source: { field: 'expert_host_ram_mib', history: 'expertHostRam' },
      },
    ],
  },
}

/** The panel type's description. Undefined for a bespoke type, which draws
 *  itself, and for one this build does not implement. */
export function panelDescription(type: string): PanelDescription | undefined {
  return Object.hasOwn(PANEL_DESCRIPTIONS, type)
    ? PANEL_DESCRIPTIONS[type as DescribedPanelType]
    : undefined
}

/**
 * Speculative decoding not in use, or in use and idle so far: either way a
 * sentence, because a panel of dashes would look like a fault.
 *
 * Any one of the four figures says a drafter is configured. vLLM answers with
 * its lifetime counters, present only with a drafter and at zero until it
 * drafts. SGLang has no token counters: it answers with its acceptance gauges
 * once it has verified a draft, and with its draft-round count, zero until then.
 */
function specDecodeNotice({ metric, aggregate, label }: EngineSubject): string | null {
  const draftTokens = metric('spec_decode_draft_tokens_total')
  const drafts = metric('spec_decode_drafts_total')
  const accepted =
    metric('spec_decode_acceptance_rate') ?? metric('spec_decode_mean_acceptance_length')

  // Under the aggregate the absence speaks for every model at once, so naming
  // one would be wrong.
  const subject = label ?? 'This engine'
  if (draftTokens === null && drafts === null && accepted === null) {
    return aggregate
      ? 'No model is using speculative decoding.'
      : `${subject} is not using speculative decoding.`
  }
  if (!draftTokens && !drafts && accepted === null) {
    return aggregate
      ? 'No model has drafted a token yet.'
      : `${subject} has drafted no tokens yet.`
  }
  return null
}
