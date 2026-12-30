import { describe, expect, it } from 'vitest'
import { DEFAULT_PRESET } from '@/lib/color/presets'
import { engineMetricReader } from '@/lib/engineMetrics'
import { ALL_ENGINES_KEY } from '@/lib/metricsHistoryStore'
import { DEFAULT_SLO } from '@/lib/slo'
import { makeReading } from '@/test/readings'
import type { EngineMetrics, GpuMetrics, MetricGroup, MetricsSnapshot } from '@/types/metrics'
import type { DashboardColors, SeriesColors } from './colors'
import {
  PANEL_DESCRIPTIONS,
  type DescribedPanelType,
  type EngineSubject,
  type GpuSubject,
} from './descriptions'
import { defaultSeries } from './forms'
import { isUnread, overlaid, partsWhole, resolveReadings, type Described, type SeriesReading } from './readings'

const GPU: GpuMetrics = {
  index: 1,
  name: 'NVIDIA GB10',
  utilization_percent: 70,
  memory_total_bytes: 48 * 1024 ** 3,
  memory_used_bytes: 24 * 1024 ** 3,
  temperature_celsius: 60,
  power_watts: 150,
  power_limit_watts: 300,
  clock_graphics_mhz: 2100,
  clock_sm_mhz: null,
  clock_memory_mhz: null,
  fan_speed_percent: null,
  pcie_rx_bytes_per_sec: null,
  pcie_tx_bytes_per_sec: null,
}

const SNAPSHOT = {
  cpu: {
    name: 'Grace',
    aggregate_percent: 0,
    per_core: [
      { id: 0, usage_percent: 90 },
      { id: 4, usage_percent: 5 },
    ],
  },
  memory: {
    total_bytes: 128,
    used_bytes: 64,
    available_bytes: 64,
    cached_bytes: 8,
    swap_total_bytes: 0,
    swap_used_bytes: 0,
    pressure_some_avg10_percent: 0,
    gpu_estimated_bytes: 24,
    gpu_memory_total_bytes: null,
    gpu_memory_used_bytes: null,
    is_unified: true,
  },
} as MetricsSnapshot

const KEY = 'Vllm-http://localhost:8000'

/** An engine subject over the metrics named, reporting every group but those
 *  left out. */
function engine(
  metrics: Partial<EngineMetrics>,
  { without = [], ...rest }: Partial<EngineSubject> & { without?: MetricGroup[] } = {},
): EngineSubject {
  return {
    metric: engineMetricReader({
      status: { type: 'Running' },
      model: null,
      model_metadata_error: 'Unavailable',
      metrics: metrics as EngineMetrics,
    }),
    reports: (group) => !without.includes(group),
    historyKey: KEY,
    statistic: 'avg',
    slo: DEFAULT_SLO,
    label: null,
    aggregate: false,
    ...rest,
  }
}

function read(
  type: DescribedPanelType,
  subject: GpuSubject | MetricsSnapshot | EngineSubject,
  selection: readonly string[] = defaultSeries(type, undefined),
  { colors, panelColors }: { colors?: DashboardColors; panelColors?: SeriesColors } = {},
): SeriesReading[] {
  return resolveReadings(
    { description: PANEL_DESCRIPTIONS[type], subject } as Described,
    { type, series: [...selection], colors: panelColors },
    colors,
  )
}

const byId = (readings: SeriesReading[], id: string) => readings.find((r) => r.id === id)!
const value = (value: number) => ({ state: 'value', value })
const NOT_REPORTED = { state: 'not-reported' }
const PENDING = { state: 'pending' }

describe('reading a GPU', () => {
  it('charts one of several GPUs under its own index, and a lone one under none', () => {
    expect(read('gpu-utilization', { gpu: GPU, multiGpu: true })[0]).toMatchObject({
      now: value(70),
      max: 100,
      history: 'gpu:1:gpuUtil',
    })
    expect(read('gpu-utilization', { gpu: GPU, multiGpu: false })[0].history).toBe('gpuUtil')
  })

  it('does not report a value the device lacks, and charts none', () => {
    const [rx] = read('gpu-pcie', { gpu: GPU, multiGpu: false })
    expect(rx).toMatchObject({ now: NOT_REPORTED, history: null })
  })

  it('reads power against the limit, else the peak it names, else nothing', () => {
    const power = (gpu: Partial<GpuMetrics>) =>
      read('gpu-power', { gpu: { ...GPU, ...gpu }, multiGpu: false })[0]

    expect(power({})).toMatchObject({ now: value(150), max: 300, detail: null })
    expect(power({ power_limit_watts: null, power_peak_watts: 214.6 })).toMatchObject({
      max: 214.6,
      detail: '215 W peak',
    })
    expect(power({ power_limit_watts: null })).toMatchObject({ max: null, detail: null })
  })

  it('judges power by shares of its limit in watts, and by nothing without one', () => {
    const limits = (gpu: Partial<GpuMetrics>) =>
      read('gpu-power', { gpu: { ...GPU, ...gpu }, multiGpu: false })[0].limits

    expect(limits({})).toEqual({ warning: 240, critical: 285 })
    // The highest draw so far is a scale to draw against, not a limit.
    expect(limits({ power_limit_watts: null, power_peak_watts: 214.6 })).toBeNull()
  })

  it('says what the memory percentage is a share of', () => {
    expect(read('gpu-memory', { gpu: GPU, multiGpu: false })[0]).toMatchObject({
      now: value(50),
      detail: '24.0 GB / 48.0 GB',
    })
  })
})

describe('reading the host', () => {
  it('keeps a zero a value', () => {
    expect(read('cpu-utilization', SNAPSHOT)[0].now).toEqual(value(0))
  })

  it('reads memory as what is used of the pool and the parts that make it up', () => {
    const readings = read('memory', SNAPSHOT)

    expect(byId(readings, 'used')).toMatchObject({
      unit: 'bytes',
      now: value(64),
      max: 128,
      limits: { warning: 115.2, critical: 121.6 },
      part: false,
    })
    expect(byId(readings, 'gpu')).toMatchObject({
      now: value(24),
      max: null,
      part: true,
      history: 'memoryGpu',
    })
    expect(byId(readings, 'free').part).toBe(false)
    expect(partsWhole({ description: PANEL_DESCRIPTIONS.memory, subject: SNAPSHOT } as Described)).toBe(128)
  })

  it('says how much of the swap is used, and of how much where there is any', () => {
    const GIB = 1024 ** 3
    const swap = (total: number, used: number) => {
      const memory = { ...SNAPSHOT.memory, swap_total_bytes: total, swap_used_bytes: used }
      return byId(read('memory', { ...SNAPSHOT, memory }), 'swap')
    }
    expect(swap(16 * GIB, 4 * GIB)).toMatchObject({
      now: value(4 * GIB),
      detail: '4.0 GB / 16.0 GB',
      max: null,
      history: null,
      part: false,
    })
    expect(swap(0, 0)).toMatchObject({ now: value(0), detail: null })
  })

  it('tells no memory pressure from a kernel that does not report it', () => {
    const pressure = (percent: number | null) => {
      const memory = { ...SNAPSHOT.memory, pressure_some_avg10_percent: percent }
      return byId(read('memory', { ...SNAPSHOT, memory }), 'pressure').now
    }
    expect(pressure(0)).toEqual(value(0))
    expect(pressure(null)).toEqual({ state: 'not-reported', word: 'unavailable' })
  })

  it('has no whole where the parts are read against none', () => {
    const disk = { description: PANEL_DESCRIPTIONS['disk-io'], subject: SNAPSHOT } as Described
    expect(partsWhole(disk)).toBeNull()
  })

  it('gives every core a reading, all on one scale', () => {
    const cores = read('cpu-cores', SNAPSHOT)

    expect(cores.map(({ id, label, now, history }) => ({ id, label, now, history }))).toEqual([
      { id: 'core:0', label: 'Core 0', now: value(90), history: 'cpuCore:0' },
      { id: 'core:4', label: 'Core 4', now: value(5), history: 'cpuCore:4' },
    ])
    expect(new Set(cores.map(({ max, unit, color }) => `${max} ${unit} ${color}`)).size).toBe(1)
  })
})

describe('a panel with nothing to read yet', () => {
  const unread = (values: Partial<EngineMetrics>, type: DescribedPanelType, without?: MetricGroup[]) =>
    isUnread(read(type, engine(values, { without })))

  it('is one whose every reported series still waits for its first value', () => {
    expect(unread({}, 'engine-latency')).toBe(true)
    expect(unread({}, 'engine-latency', ['ItlMean', 'BatchSize'])).toBe(true)
    expect(unread({ ttft_ms: 200 }, 'engine-latency')).toBe(false)
  })

  it('may have totals: they start at zero', () => {
    expect(unread({ total_prompt_tokens: 0 }, 'engine-prefill-throughput')).toBe(true)
  })

  it('is not one that shows a count of zero, or that nothing is reported for', () => {
    expect(unread({ active_requests: 0, queued_requests: 0 }, 'engine-requests')).toBe(false)
    expect(isUnread([makeReading({ now: { state: 'not-reported' } })])).toBe(false)
  })
})

describe('reading an engine', () => {
  it('tells a value, one that has yet to arrive and one never reported apart', () => {
    const readings = read(
      'engine-cache',
      engine({ kv_cache_percent: 42 }, { without: ['PrefixCache'] }),
    )
    expect(byId(readings, 'kv')).toMatchObject({ now: value(42), history: `${KEY}:kvCache` })
    expect(byId(readings, 'prefix-hit')).toMatchObject({ now: NOT_REPORTED, history: null })
    expect(read('engine-cache', engine({}))[0]).toMatchObject({
      now: PENDING,
      history: `${KEY}:kvCache`,
    })
  })

  it('charts the combined figures under all models', () => {
    const [live] = read(
      'engine-decode-throughput',
      engine({ tokens_per_sec: 90 }, { historyKey: ALL_ENGINES_KEY, aggregate: true }),
    )
    expect(live.history).toBe('all-engines:tps')
  })

  it('reads a full scale off another field, and has none where it is zero', () => {
    const onGpu = (experts_total: number) =>
      byId(read('engine-experts', engine({ experts_on_gpu: 0, experts_total })), 'on-gpu')

    expect(onGpu(960)).toMatchObject({ max: 960, detail: 'of 960' })
    expect(onGpu(0).max).toBeNull()
  })

  it('counts active requests against the slots of an engine that reports them', () => {
    const metrics = { active_requests: 3, request_slots: 8 }
    expect(read('engine-requests', engine(metrics))[0].detail).toBe('of 8 slots')
    expect(
      read('engine-requests', engine(metrics, { without: ['RequestSlots'] }))[0].detail,
    ).toBeNull()
  })
})

describe('reading requests under memory pressure', () => {
  const metrics = { swapped_requests: 2, preemptions_total: 76 }

  it('judges the swapped ones, a live count, and not a total of past preemptions', () => {
    const readings = read('engine-requests', engine(metrics))
    expect(byId(readings, 'swapped').limits).not.toBeNull()
    expect(byId(readings, 'preempted')).toMatchObject({ now: value(76), limits: null })
  })
})

describe('reading a latency', () => {
  const metrics: Partial<EngineMetrics> = {
    ttft_ms: 210,
    ttft_percentiles: { p50_ms: 200, p95_ms: 400, p99_ms: 900 },
  }
  const ttft = (options: Parameters<typeof engine>[1]) =>
    byId(read('engine-latency', engine(metrics, options)), 'ttft')

  it('follows the dashboard’s statistic, value and line together', () => {
    expect(ttft({})).toMatchObject({ label: 'TTFT', now: value(210), history: `${KEY}:ttft` })
    expect(ttft({ statistic: 'p95' })).toMatchObject({
      label: 'TTFT p95',
      now: value(400),
      history: `${KEY}:ttftP95`,
    })
  })

  it('names the mean when it stands in for a percentile not reported', () => {
    expect(ttft({ statistic: 'p99', without: ['TtftTail'] })).toMatchObject({
      label: 'TTFT mean',
      now: value(210),
      history: `${KEY}:ttft`,
    })
  })

  it('names the percentile that is not reported', () => {
    const without: MetricGroup[] = ['TtftTail', 'TtftMean']
    expect(ttft({ statistic: 'p99', without })).toMatchObject({
      label: 'TTFT p99',
      now: NOT_REPORTED,
    })
  })

  it('is not reported in the mean when only percentiles are', () => {
    expect(ttft({ without: ['TtftMean'] })).toMatchObject({
      label: 'TTFT mean',
      now: NOT_REPORTED,
      history: null,
    })
  })
})

describe('drawing over each other or in rows', () => {
  const shared = (type: DescribedPanelType, subject: Parameters<typeof read>[1], ids: string[]) =>
    overlaid('line', read(type, subject, ids))

  it('overlays up to three of one unit', () => {
    expect(shared('engine-latency', engine({}), ['ttft'])).toBe(true)
    expect(shared('engine-latency', engine({}), ['ttft', 'itl', 'e2e'])).toBe(true)
    expect(shared('engine-latency', engine({}), ['ttft', 'queue', 'itl', 'e2e'])).toBe(false)
  })

  it('gives different units a row each', () => {
    expect(shared('engine-latency', engine({}), ['ttft', 'batch'])).toBe(false)
  })

  it('gives a series with limits a row, unless it is alone', () => {
    expect(shared('engine-cache', engine({}), ['kv', 'prefix-hit'])).toBe(false)
    expect(shared('engine-cache', engine({}), ['kv'])).toBe(true)
  })

  it('gives each of several columns a row', () => {
    const requests = read('engine-requests', engine({}), ['active', 'queued'])
    expect(overlaid('area', requests)).toBe(true)
    expect(overlaid('columns', requests)).toBe(false)
    expect(overlaid('columns', requests.slice(0, 1))).toBe(true)
  })
})

describe('what a trend draws', () => {
  it('is known for a series this engine does not report, and none for a running total', () => {
    const readings = read('engine-cache', engine({}, { without: ['PrefixCache'] }))
    expect(readings.map(({ id, charted }) => [id, charted])).toEqual([
      ['kv', true],
      ['prefix-hit', true],
      ['prefix-queries', false],
    ])
  })
})

describe('reading goodput', () => {
  const metrics: Partial<EngineMetrics> = {
    // Half within 100 ms, all within 1 s.
    ttft_buckets: [
      { le_seconds: 0.1, cumulative_count: 50 },
      { le_seconds: 1, cumulative_count: 100 },
    ],
    ttft_goodput_pct: 12,
    itl_goodput_pct: 98,
    e2e_goodput_pct: 97,
    tpot_goodput_pct: 1,
  }

  it('recomputes it at the operator’s objective, which the label names', () => {
    const slo = { ...DEFAULT_SLO, ttftMs: 100 }
    const readings = read('engine-slo-goodput', engine(metrics, { slo }))

    expect(byId(readings, 'ttft')).toMatchObject({ label: 'TTFT ≤ 100 ms', now: value(50) })
    // The worst of TTFT, ITL and E2E; TPOT is not one of the combined three.
    expect(byId(readings, 'combined')).toMatchObject({ label: 'Combined', now: value(50) })
  })

  it('falls back to the backend’s figure for an engine shipping no buckets', () => {
    const readings = read('engine-slo-goodput', engine(metrics))
    expect(byId(readings, 'itl').now).toEqual(value(98))
  })

  it('leaves an unreported latency out of the combined figure', () => {
    const readings = read('engine-slo-goodput', engine(metrics, { without: ['TtftTail'] }))
    expect(byId(readings, 'ttft').now).toEqual(NOT_REPORTED)
    expect(byId(readings, 'combined').now).toEqual(value(97))
  })

  it('combines nothing on an engine reporting none of the three', () => {
    const readings = read(
      'engine-slo-goodput',
      engine(metrics, { without: ['TtftTail', 'ItlPercentiles', 'E2ePercentiles'] }),
    )
    expect(byId(readings, 'combined').now).toEqual(NOT_REPORTED)
    expect(byId(readings, 'tpot').now).toEqual(value(1))
  })
})

describe('the series a panel shows', () => {
  const ids = (readings: SeriesReading[]) => readings.map((r) => r.id)

  it('gives each the color its operator chose, whichever neighbors are hidden', () => {
    const own = (selection: string[]) =>
      Object.fromEntries(
        read('engine-latency', engine({}), selection, {
          colors: {
            preset: DEFAULT_PRESET,
            series: { 'engine-latency.ttft': 7, 'engine-latency.queue': '#0A8F6C' },
          },
          panelColors: { queue: '#123456' },
        }).map(({ id, color }) => [id, color]),
      )
    const all = own(['ttft', 'queue', 'e2e'])
    expect(all).toMatchObject({ ttft: 7, queue: '#123456' })
    expect(own(['queue', 'e2e'])).toEqual({ queue: all.queue, e2e: all.e2e })
  })

  it('marks a memory-pressure count as quiet until it is above zero', () => {
    const calm = { swapped_requests: 0, preemptions_total: null }
    const quiet = (metrics: Parameters<typeof engine>[0]) =>
      ids(read('engine-requests', engine(metrics)).filter((reading) => reading.quiet))
    expect(quiet(calm)).toEqual(['swapped', 'preempted'])
    expect(quiet({ ...calm, swapped_requests: 2 })).toEqual(['preempted'])
    // Above one that is not quiet it is written as its zero, not left as a hole.
    expect(quiet({ swapped_requests: 0, preemptions_total: 4 })).toEqual([])
  })

  it('says so when an engine keeps no such count', () => {
    const readings = read('engine-requests', engine({}, { without: ['Preemptions'] }))
    expect(byId(readings, 'swapped').now).toEqual(NOT_REPORTED)
    expect(byId(readings, 'preempted').now).toEqual(NOT_REPORTED)
  })

  it('shows a quiet count that is all the operator chose', () => {
    expect(ids(read('engine-requests', engine({ swapped_requests: 0 }), ['swapped']))).toEqual([
      'swapped',
    ])
  })
})

describe('a panel’s notice and device', () => {
  const notice = (type: DescribedPanelType, subject: unknown) =>
    PANEL_DESCRIPTIONS[type].notice?.(subject as never) ?? null

  it('says which reading a GPU lacks', () => {
    expect(notice('gpu-fan', { gpu: GPU })).toBe('This GPU has no fan to report.')
    expect(notice('gpu-pcie', { gpu: GPU })).toBe('This GPU has no PCIe link to report.')
    expect(notice('gpu-power', { gpu: GPU })).toBeNull()
  })

  it('tells an engine without a drafter from one that has yet to draft', () => {
    expect(notice('engine-spec-decode', engine({}))).toBe(
      'This engine is not using speculative decoding.',
    )
    expect(
      notice('engine-spec-decode', engine({ spec_decode_drafts_total: 0 }, { label: 'vLLM a:1' })),
    ).toBe('vLLM a:1 has drafted no tokens yet.')
    expect(
      notice('engine-spec-decode', engine({}, { label: 'All models', aggregate: true })),
    ).toBe('No model is using speculative decoding.')
    // SGLang answers with its gauges alone.
    expect(
      notice('engine-spec-decode', engine({ spec_decode_mean_acceptance_length: 1.8 })),
    ).toBeNull()
  })

  it('names a GPU by its index too on a host with several', () => {
    const device = (gpu: Partial<GpuMetrics>, multiGpu: boolean) =>
      PANEL_DESCRIPTIONS['gpu-power'].device?.({ gpu: { ...GPU, ...gpu }, multiGpu } as never)

    expect(device({}, false)).toBe('NVIDIA GB10')
    expect(device({}, true)).toBe('GPU 1 · NVIDIA GB10')
    expect(device({ name: null }, true)).toBe('GPU 1')
  })

  it('names the memory its scale ends at, and what the machine is sold with beside that', () => {
    const device = (memory: object) => PANEL_DESCRIPTIONS.memory.device?.({ memory } as never)
    const GIB = 1024 ** 3
    // A DGX Spark, whose firmware keeps a part of the pool to itself.
    const spark = { total_bytes: 121.7 * GIB, display_total_bytes: 128 * GIB, is_unified: true }
    expect(device(spark)).toBe('121.7 of 128 GB usable')
    expect(device({ ...spark, total_bytes: 128 * GIB })).toBe('128 GB unified')
    // Beside a graphics card the other size is the card's own memory.
    expect(device({ ...spark, total_bytes: 15.5 * GIB, is_unified: false })).toBe('15.5 GB')
  })
})
