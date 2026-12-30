/**
 * What each numeric panel type shows: its series, and what is known about each
 * one before any data arrives.
 *
 * Everything about how a panel can be drawn derives from here: which chart
 * types it offers (`forms.ts`), what its settings list, and what every form
 * draws (`readings.ts`). So none of them can disagree about what a panel holds.
 *
 * **The series ids are persisted**, in a panel's `series`. Adding, renaming or
 * removing one bumps `DASHBOARD_SCHEMA_VERSION`, which says why.
 *
 * Reached from `schema.ts`, which the history store imports: import the store
 * for its types only, or the modules load in a cycle.
 */

import type { Slot } from '@/lib/color/presets'
import { formatGiB, formatNumber, formatReading } from '@/lib/format'
import { gpuIndexOf } from '@/lib/identity'
import { gpuMemoryPercent, memoryParts } from '@/lib/memorySplit'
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
import type { PanelForm } from './forms'
import { formatLimit, type Limits } from './limits'
import type { PANEL_TYPES, PanelType } from './panels'

/** What a value is counted in. Decides how it is written (`formatReading`) and
 *  which others it can share a plot with. */
export type Unit =
  | 'percent'
  /** A percentage whose tenths matter: 99.4% goodput is not 100%. */
  | 'percent-tenths'
  /** One that matters from its first hundredth on: 0.04% pressure is not none. */
  | 'percent-hundredths'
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
  /** Which of the preset's eight colors it wears. No two series of a type share
   *  one, and a measure has the same in every type that shows it. 1, 3, 6 and 7
   *  are the warm ones, which a series with limits never wears: its chart can
   *  show amber and red beside it. */
  color: Slot
  unit: Unit
  /** Shown only above zero, or to say it is not reported: the count appearing
   *  at all is the signal. */
  quietAtZero?: true
}

/** A series read off hardware: a GPU, or the host's snapshot. */
export interface HardwareSeries<S, H extends string> extends SeriesTraits {
  /** The current value. Null when the device has none. */
  read: (subject: S) => number | null
  /** What stands in place of a value the device never gives, where that is not
   *  "not reported". */
  missing?: string
  /** Full scale: a constant, or read off the device (the power limit). */
  max?: number | ((subject: S) => number | null)
  /** What the value is judged by: constants, or read off the device. */
  limits?: Limits | ((subject: S) => Limits | null)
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
  /** Only a live figure has any. A retained one (ADR-0005) tells of weeks, so
   *  a state on it would say nothing about now. */
  limits?: Limits
  /** What a retained figure is meant to reach, lowest first: marks to read it
   *  against, and never a state. */
  targets?: readonly number[]
  detail?: (subject: EngineSubject) => string | null
}

/** One series per member of something the host has several of (CPU cores). */
export interface SeriesFamily {
  /** What the members are, as a list of them is named. */
  label: string
  /** The one all members wear. */
  color: Slot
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
  /** The form recommended for the type: what a panel draws until its operator
   *  picks another. */
  auto: PanelForm
  /** Series that add up to a whole, bottom of the stack first. `of` is the
   *  series they, or the first of them, add up to: it gives a stack its header
   *  value and its limits, and where the parts are not added up it stands for
   *  them (`defaultSeries`). `whole` is the full scale they are read against,
   *  where there is one. */
  parts?: {
    series: readonly string[]
    of?: string
    whole?: (subject: S) => number | null
  }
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

/** Limits given as percentages of a full scale, in its own unit. None without
 *  a scale to take them of. */
function shareOf(scale: number | null, percent: Limits): Limits | null {
  return scale
    ? { warning: (scale * percent.warning) / 100, critical: (scale * percent.critical) / 100 }
    : null
}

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
    auto: 'area',
    series: [
      { id: 'live', label: 'Live', color: 1, unit: 'tokens-per-sec', source: phase.live },
      { id: 'avg', label: 'Avg', color: 2, unit: 'tokens-per-sec', source: phase.average },
      {
        id: 'per-request',
        label: 'Per request',
        color: 3,
        unit: 'tokens-per-sec',
        source: phase.perRequest,
      },
      {
        id: 'total',
        label: phase.totalLabel,
        color: 7,
        unit: 'tokens',
        source: phase.total,
      },
    ],
  }
}

/** Nearly every request meeting its objective is the only good answer. */
const GOODPUT = {
  unit: 'percent-tenths',
  max: 100,
  targets: [90, 99],
} as const

const ACCEPTANCE = {
  unit: 'percent',
  max: 100,
} as const

/** Signs of an engine under memory pressure, which is news only once there are
 *  any. */
const PRESSURE = { unit: 'count', quietAtZero: true } as const

/** One entry per numeric panel type. A type added to `PANEL_TYPES` does not
 *  compile until it is described here or marked `bespoke`. */
export const PANEL_DESCRIPTIONS: Record<DescribedPanelType, PanelDescription> = {
  'gpu-utilization': {
    source: 'gpu',
    auto: 'line',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpu.utilization_percent === null ? 'This GPU does not report its utilization.' : null,
    series: [
      {
        id: 'util',
        label: 'GPU utilization',
        color: 1,
        unit: 'percent',
        max: 100,
        history: 'gpuUtil',
        read: ({ gpu }) => gpu.utilization_percent,
      },
    ],
  },
  'gpu-temperature': {
    source: 'gpu',
    auto: 'line',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpu.temperature_celsius === null ? 'This GPU does not report its temperature.' : null,
    series: [
      {
        id: 'temp',
        label: 'GPU temperature',
        color: 8,
        unit: 'celsius',
        max: 100,
        limits: THRESHOLDS.gpuTemp,
        history: 'gpuTemp',
        read: ({ gpu }) => gpu.temperature_celsius,
      },
    ],
  },
  'gpu-power': {
    source: 'gpu',
    auto: 'gauge',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpu.power_watts === null ? 'This GPU does not report its power draw.' : null,
    series: [
      {
        id: 'power',
        label: 'GPU power',
        color: 2,
        unit: 'watts',
        // The limit, else the highest draw the server has seen, which the
        // detail names as the peak. A GPU with neither has no full scale.
        max: ({ gpu }) => gpu.power_limit_watts ?? gpu.power_peak_watts ?? null,
        detail: ({ gpu }) =>
          gpu.power_limit_watts === null && gpu.power_peak_watts
            ? `${formatNumber(gpu.power_peak_watts)} W peak`
            : null,
        // Of the limit only: a share of the highest draw seen so far says
        // nothing about what is safe.
        limits: ({ gpu }) => shareOf(gpu.power_limit_watts, THRESHOLDS.gpuPower),
        history: 'gpuPower',
        read: ({ gpu }) => gpu.power_watts,
      },
    ],
  },
  'gpu-clock': {
    source: 'gpu',
    auto: 'line',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpu.clock_graphics_mhz === null ? 'This GPU does not report its clock.' : null,
    series: [
      {
        id: 'clock',
        label: 'Graphics',
        color: 7,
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
    auto: 'level',
    device: gpuDevice,
    notice: ({ gpu }) =>
      gpuMemoryPercent(gpu) === null ? 'This GPU does not report its own memory pool.' : null,
    series: [
      {
        id: 'vram',
        label: 'VRAM',
        color: 4,
        unit: 'percent',
        max: 100,
        history: 'gpuMemory',
        read: ({ gpu }) => gpuMemoryPercent(gpu),
        // A percentage alone does not say whether the next model fits.
        detail: ({ gpu }) =>
          gpu.memory_used_bytes != null && gpu.memory_total_bytes
            ? `${formatGiB(gpu.memory_used_bytes)} / ${formatGiB(gpu.memory_total_bytes)}`
            : null,
      },
    ],
  },
  'gpu-fan': {
    source: 'gpu',
    auto: 'level',
    device: gpuDevice,
    notice: ({ gpu }) => (gpu.fan_speed_percent === null ? 'This GPU has no fan to report.' : null),
    series: [
      // No thresholds: a fan at 100% is the cooling working, not a fault.
      {
        id: 'fan',
        label: 'Fan',
        color: 5,
        unit: 'percent',
        max: 100,
        history: 'gpuFan',
        read: ({ gpu }) => gpu.fan_speed_percent,
      },
    ],
  },
  'gpu-pcie': {
    source: 'gpu',
    auto: 'line',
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
        color: 1,
        unit: 'bytes-per-sec',
        history: 'gpuPcieRx',
        read: ({ gpu }) => gpu.pcie_rx_bytes_per_sec,
      },
      {
        id: 'tx',
        label: 'TX',
        color: 2,
        unit: 'bytes-per-sec',
        history: 'gpuPcieTx',
        read: ({ gpu }) => gpu.pcie_tx_bytes_per_sec,
      },
    ],
  },

  'cpu-utilization': {
    source: 'host',
    auto: 'line',
    device: ({ cpu }) => cpu.name,
    series: [
      {
        id: 'cpu',
        label: 'CPU utilization',
        color: 5,
        unit: 'percent',
        max: 100,
        limits: THRESHOLDS.cpuUsage,
        history: 'cpuAggregate',
        read: ({ cpu }) => cpu.aggregate_percent,
      },
    ],
  },
  'cpu-cores': {
    source: 'host',
    auto: 'heatmap',
    device: ({ cpu }) => cpu.name,
    notice: ({ cpu }) =>
      cpu.per_core.length === 0 ? 'This host reports no per-core load.' : null,
    series: [],
    family: {
      label: 'CPU cores',
      color: 5,
      unit: 'percent',
      max: 100,
      bands: [20, 40, 60, 80],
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
    auto: 'stacked',
    // The pool's size is this panel's "which hardware": on a unified host it is
    // the one pool the GPU also draws from. That host is sold with more than
    // its kernel has to give, and the scale and the limits are of the latter.
    device: ({ memory }) => {
      const size = (bytes: number) => formatLimit(bytes, 'bytes')
      const usable = size(memory.total_bytes)
      if (!memory.is_unified) return usable
      const fitted = size(memory.display_total_bytes ?? memory.total_bytes)
      return fitted === usable ? `${usable} unified` : `${usable.split(' ')[0]} of ${fitted} usable`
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
        color: 8,
        unit: 'bytes',
        max: ({ memory }) => memory.total_bytes,
        limits: ({ memory }) => shareOf(memory.total_bytes, THRESHOLDS.memoryUsage),
        history: 'memoryUsed',
        read: ({ memory }) => memory.used_bytes,
      },
      {
        id: 'gpu',
        label: 'GPU',
        color: 4,
        unit: 'bytes',
        history: 'memoryGpu',
        read: ({ memory }) => memoryParts(memory).gpu,
      },
      {
        id: 'cpu',
        label: 'CPU',
        color: 5,
        unit: 'bytes',
        history: 'memoryCpu',
        read: ({ memory }) => memoryParts(memory).cpu,
      },
      {
        id: 'cache',
        label: 'Cache',
        color: 2,
        unit: 'bytes',
        history: 'memoryCached',
        read: ({ memory }) => memoryParts(memory).cache,
      },
      {
        id: 'free',
        label: 'Free',
        color: 7,
        unit: 'bytes',
        history: 'memoryFree',
        read: ({ memory }) => memoryParts(memory).free,
      },
      {
        id: 'swap',
        label: 'Swap',
        color: 1,
        unit: 'bytes',
        read: ({ memory }) => memory.swap_used_bytes,
        detail: ({ memory }) =>
          memory.swap_total_bytes > 0
            ? `${formatGiB(memory.swap_used_bytes)} / ${formatGiB(memory.swap_total_bytes)}`
            : null,
      },
      {
        id: 'pressure',
        label: 'Pressure',
        color: 3,
        unit: 'percent-hundredths',
        read: ({ memory }) => memory.pressure_some_avg10_percent,
        missing: 'unavailable',
      },
    ],
  },
  'disk-io': {
    source: 'host',
    auto: 'line',
    device: ({ disk }) => disk.name,
    parts: { series: ['read', 'write'] },
    series: [
      {
        id: 'read',
        label: 'Read',
        color: 1,
        unit: 'bytes-per-sec',
        history: 'diskRead',
        read: ({ disk }) => disk.read_bytes_per_sec,
      },
      {
        id: 'write',
        label: 'Write',
        color: 2,
        unit: 'bytes-per-sec',
        history: 'diskWrite',
        read: ({ disk }) => disk.write_bytes_per_sec,
      },
    ],
  },
  'network-io': {
    source: 'host',
    auto: 'line',
    device: ({ network }) => network.name,
    parts: { series: ['rx', 'tx'] },
    series: [
      {
        id: 'rx',
        label: 'RX',
        color: 1,
        unit: 'bytes-per-sec',
        history: 'networkRx',
        read: ({ network }) => network.rx_bytes_per_sec,
      },
      {
        id: 'tx',
        label: 'TX',
        color: 2,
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
  'engine-latency': {
    source: 'engine',
    auto: 'line',
    series: [
      {
        id: 'ttft',
        label: 'TTFT',
        color: 1,
        unit: 'ms',
        source: { latency: 'ttft' },
      },
      {
        id: 'queue',
        label: 'Queue',
        color: 2,
        unit: 'ms',
        source: { field: 'queue_time_ms', history: 'queueTime' },
      },
      {
        id: 'itl',
        label: 'ITL',
        color: 3,
        unit: 'ms',
        source: { latency: 'itl' },
      },
      {
        id: 'tpot',
        label: 'TPOT',
        color: 4,
        unit: 'ms',
        source: { latency: 'tpot' },
      },
      {
        id: 'e2e',
        label: 'E2E',
        color: 5,
        unit: 'ms',
        source: { latency: 'e2e' },
      },
      {
        id: 'batch',
        label: 'Batch',
        color: 6,
        unit: 'per-step',
        source: { field: 'avg_batch_size', history: 'batchSize' },
      },
    ],
  },
  // No history: goodput is recomputed at objectives the operator can change, so
  // a series sampled as it arrives would hold figures read at old ones.
  'engine-slo-goodput': {
    source: 'engine',
    auto: 'level',
    series: [
      {
        ...GOODPUT,
        id: 'combined',
        label: 'Combined',
        color: 8,
        source: { goodput: 'combined' },
      },
      { ...GOODPUT, id: 'ttft', label: 'TTFT', color: 1, source: { goodput: 'ttft' } },
      { ...GOODPUT, id: 'itl', label: 'ITL', color: 3, source: { goodput: 'itl' } },
      { ...GOODPUT, id: 'tpot', label: 'TPOT', color: 4, source: { goodput: 'tpot' } },
      { ...GOODPUT, id: 'e2e', label: 'E2E', color: 5, source: { goodput: 'e2e' } },
    ],
  },
  'engine-requests': {
    source: 'engine',
    auto: 'columns',
    parts: { series: ['active', 'queued'] },
    series: [
      {
        id: 'active',
        label: 'Active',
        color: 1,
        unit: 'count',
        source: { field: 'active_requests', history: 'activeRequests' },
        detail: ({ metric, reports }) => {
          const slots = reports('RequestSlots') ? metric('request_slots') : null
          return slots === null ? null : `of ${formatReading(slots, 'count').value} slots`
        },
      },
      {
        id: 'queued',
        label: 'Queued',
        color: 2,
        unit: 'count',
        source: { field: 'queued_requests', history: 'queuedRequests' },
      },
      {
        id: 'total',
        label: 'Total',
        color: 7,
        unit: 'count',
        source: { field: 'total_requests' },
      },
      {
        ...PRESSURE,
        id: 'swapped',
        label: 'Swapped',
        color: 5,
        limits: { warning: 1, critical: 1 },
        source: { field: 'swapped_requests' },
      },
      // A total since the figures were last reset. One from last week says
      // nothing about now, so it has no limit.
      {
        ...PRESSURE,
        id: 'preempted',
        label: 'Preempted',
        color: 6,
        source: { field: 'preemptions_total' },
      },
    ],
  },
  'engine-cache': {
    source: 'engine',
    auto: 'line',
    series: [
      {
        id: 'kv',
        label: 'KV cache',
        color: 4,
        unit: 'percent',
        max: 100,
        limits: THRESHOLDS.kvCache,
        source: { field: 'kv_cache_percent', history: 'kvCache' },
      },
      {
        id: 'prefix-hit',
        label: 'Prefix hit',
        color: 5,
        unit: 'percent',
        max: 100,
        source: { field: 'prefix_cache_hit_rate', history: 'prefixCacheHit' },
      },
      {
        id: 'prefix-queries',
        label: 'Prefix queries',
        color: 7,
        unit: 'tokens',
        source: { field: 'prefix_cache_queries_total' },
      },
    ],
  },
  'engine-spec-decode': {
    source: 'engine',
    auto: 'table',
    notice: specDecodeNotice,
    series: [
      {
        ...ACCEPTANCE,
        id: 'acceptance',
        label: 'TAR',
        color: 1,
        source: { field: 'spec_decode_acceptance_rate', history: 'specAcceptanceRate' },
      },
      {
        ...ACCEPTANCE,
        id: 'acceptance-live',
        label: 'TAR live',
        color: 2,
        source: { field: 'spec_decode_acceptance_rate_live', history: 'specAcceptanceRateLive' },
      },
      {
        id: 'accept-length',
        label: 'Accept length',
        color: 3,
        unit: 'tokens-per-draft',
        source: { field: 'spec_decode_mean_acceptance_length', history: 'specAcceptanceLength' },
      },
      {
        id: 'accepted',
        label: 'Accepted',
        color: 5,
        unit: 'tokens',
        source: { field: 'spec_decode_accepted_tokens_total' },
      },
      {
        id: 'drafted',
        label: 'Drafted',
        color: 7,
        unit: 'tokens',
        source: { field: 'spec_decode_draft_tokens_total' },
      },
    ],
  },
  // The GPU cache and the host-RAM copy are separate allocations, never summed
  // (ADR-0004), so they are not `parts` of anything.
  'engine-experts': {
    source: 'engine',
    auto: 'table',
    series: [
      {
        id: 'on-gpu',
        label: 'On GPU',
        color: 4,
        unit: 'count',
        max: 'experts_total',
        source: { field: 'experts_on_gpu', history: 'expertsOnGpu' },
        detail: ({ metric }) => {
          const total = metric('experts_total')
          return total === null ? null : `of ${formatReading(total, 'count').value}`
        },
      },
      {
        id: 'gpu-cache',
        label: 'GPU cache',
        color: 2,
        unit: 'mib',
        source: { field: 'expert_gpu_cache_mib', history: 'expertGpuCache' },
      },
      {
        id: 'host-ram',
        label: 'Host RAM',
        color: 5,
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
