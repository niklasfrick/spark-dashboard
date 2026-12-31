import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from '../App'
import {
  configurationResponse,
  serveConfiguration,
  type FetchMock,
} from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import {
  PANEL_TYPE_IDS,
  defaultPanelTitle,
  panelMetricGroups,
  type PanelType,
} from '../lib/dashboard/panels'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import { metricGroupOf } from '../lib/engineMetrics'
import { LATENCY_GROUPS } from '../lib/latencyMode'
import {
  BASALT_GROUPS,
  DGPP_GROUPS,
  DGPP_NO_PREFIX_GROUPS,
  HIBANA_GROUPS,
  INFERNIX_GROUPS,
  LLAMA_CPP_GROUPS,
  TENSORFOLD_GROUPS,
  TENSORFOLD_PHASE_GROUPS,
  TENSORRT_LLM_1_3_GROUPS,
  TENSORRT_LLM_GROUPS,
  SGLANG_GROUPS,
} from '../test/engineGroups'
import { HF_QWEN, OLLAMA_ENDPOINT, QWEN_AVATAR, TINYLLAMA, ollamaEngine } from '../test/ollama'
import {
  METRIC_GROUPS,
  type EngineMetrics,
  type EngineSnapshot,
  type ExpertActivity,
  type InferenceRequestData,
  type LatencyPercentiles,
  type LoadedModel,
  type MetricGroup,
  type MetricsSnapshot,
  type ModelInfo,
} from '../types/metrics'

// The engine panels through the application seam (#81): real routing, real
// configuration loading, real registry, store and binding resolution, with the
// snapshot arriving over the substituted metrics socket — the same seam the
// hardware panels use. The chart is substituted so the series each panel
// requested is assertable; every value assertion is on what the panels
// themselves render, for which most of them are laid out as tables.
substituteWebSocket()

vi.mock('@/components/charts/TrendPlot', () => import('@/test/trendPlot'))

const UNIFIED_NOTE = 'Unified memory: GPU cache and host RAM are separate parts of one pool.'

const ALPHA = 'http://localhost:8000'
const BETA = 'http://localhost:8001'

/** Every panel type that shows an engine's metrics, three to a row. */
const metricPanels = PANEL_TYPE_IDS.filter((type) => panelMetricGroups(type).length > 0).map(
  (type, i) => ({
    id: type,
    type,
    geometry: { x: (i % 3) * 4, y: Math.floor(i / 3) * 2, w: 4, h: 2 },
  }),
)

interface StoredPanel {
  id: string
  type: string
  geometry: { x: number; y: number; w: number; h: number }
  [setting: string]: unknown
}

/** Metric panels as tables: every series with its name and its value, which a
 *  trend writes inside the chart that is substituted here. */
function asTables(panels: readonly StoredPanel[]) {
  return panels.map((panel) =>
    panelMetricGroups(panel.type as PanelType).length > 0 ? { form: 'table', ...panel } : panel,
  )
}

/** The same panels twice, as tables and as the charts of `chart()`. */
function withCharts(panels: readonly StoredPanel[]): StoredPanel[] {
  return [
    ...panels,
    ...panels.map((panel) => ({
      ...panel,
      id: `${panel.id}-chart`,
      title: `${panel.title ?? defaultPanelTitle(panel.type as PanelType)} chart`,
      form: 'line',
      geometry: { ...panel.geometry, y: panel.geometry.y + 12 },
    })),
  ]
}

/** A stored page holding panels; binding omitted means `follow`. */
function storedDocument(panels: readonly StoredPanel[], page: object = {}): string {
  return JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [{ id: 'engines', name: 'Engines', ...page, panels: asTables(panels) }],
  })
}

function engineMetrics(overrides: Partial<EngineMetrics> = {}): EngineMetrics {
  return {
    tokens_per_sec: 120,
    avg_tokens_per_sec: 100,
    per_request_tps: 40,
    ttft_ms: 210,
    active_requests: 3,
    queued_requests: 1,
    kv_cache_percent: 42,
    kv_cache_is_estimated: false,
    warming_up: false,
    total_requests: 900,
    e2e_latency_ms: 4200,
    prompt_tokens_per_sec: 3000,
    avg_prompt_tokens_per_sec: 2500,
    per_request_prompt_tps: 800,
    swapped_requests: 0,
    prefix_cache_hit_rate: 55,
    queue_time_ms: 12,
    inter_token_latency_ms: 9,
    preemptions_total: 0,
    total_prompt_tokens: 1_000_000,
    total_generation_tokens: 500_000,
    prefix_cache_queries_total: 2_000_000,
    avg_batch_size: 6.5,
    ttft_percentiles: { p50_ms: 200, p95_ms: 400, p99_ms: 900 },
    itl_percentiles: null,
    e2e_percentiles: null,
    ttft_goodput_pct: 99,
    itl_goodput_pct: 98,
    e2e_goodput_pct: 97,
    ttft_buckets: null,
    itl_buckets: null,
    e2e_buckets: null,
    tpot_ms: 8,
    tpot_percentiles: null,
    tpot_goodput_pct: 96,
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
    ...overrides,
  }
}

/** An organization's Hugging Face avatar, as the backend reports it. */
const avatarOf = (org: string) => `https://cdn-avatars.huggingface.co/${org}.png`

/** A served model, identified by name, loaded from a Hugging Face repo of
 *  `org`, so it carries the org and its avatar as the backend
 *  reports them. Specs that care about the rest spread this and override what
 *  they need. */
function modelNamed(name: string, org: string): ModelInfo {
  return {
    name,
    parameter_size: null,
    quantization: null,
    precision: null,
    tensor_type: null,
    model_type: null,
    pipeline_tag: null,
    hf_org: org,
    avatar_url: avatarOf(org),
  }
}

function makeEngine(
  endpoint: string,
  overrides: Partial<EngineSnapshot> = {},
  metricOverrides: Partial<EngineMetrics> = {},
): EngineSnapshot {
  return {
    engine_type: 'Vllm',
    endpoint,
    status: { type: 'Running' },
    model: modelNamed('Qwen/Qwen3-8B', 'Qwen'),
    metrics: engineMetrics(metricOverrides),
    retained_since: null,
    recent_requests: [],
    deployment_mode: 'Native',
    ...overrides,
  }
}

/** An engine declaring `groups`, with its metrics as the backend puts them on
 *  the wire for it: every field of a group it does not declare is null, and so
 *  is each quantile of a percentiles object whose group it does not declare. */
function declaring(
  endpoint: string,
  groups: readonly MetricGroup[],
  overrides: Partial<EngineMetrics> = {},
): EngineSnapshot {
  const metrics = engineMetrics(overrides)
  for (const key of Object.keys(metrics) as Array<keyof EngineMetrics>) {
    if (key === 'warming_up' || groups.includes(metricGroupOf(key))) continue
    Object.assign(metrics, { [key]: key === 'kv_cache_is_estimated' ? false : null })
  }
  for (const [dimension, statistics] of Object.entries(LATENCY_GROUPS)) {
    const key = `${dimension}_percentiles` as keyof EngineMetrics
    const percentiles = metrics[key] as LatencyPercentiles | null
    if (!percentiles) continue
    const reported = (mode: 'p50' | 'p95' | 'p99') =>
      groups.includes(statistics[mode]) ? percentiles[`${mode}_ms`] : null
    Object.assign(metrics, {
      [key]: { p50_ms: reported('p50'), p95_ms: reported('p95'), p99_ms: reported('p99') },
    })
  }
  return makeEngine(endpoint, { metric_groups: [...groups], metrics })
}

/** A llama-server with `--metrics`, as the backend puts it on the wire: the
 *  groups it declares carry its figures, with speculative decoding configured,
 *  and everything else is null. */
function llamaCpp(overrides: Partial<EngineSnapshot> = {}): EngineSnapshot {
  return {
    ...declaring(ALPHA, LLAMA_CPP_GROUPS, SPEC_DECODE),
    engine_type: 'LlamaCpp',
    ...overrides,
  }
}

function makeSnapshot(ts: number, engines: EngineSnapshot[]): MetricsSnapshot {
  return {
    timestamp_ms: ts,
    gpu: {
      index: 0,
      name: 'NVIDIA GB10',
      utilization_percent: 76,
      memory_total_bytes: null,
      memory_used_bytes: null,
      temperature_celsius: 61,
      power_watts: 220,
      power_limit_watts: 300,
      clock_graphics_mhz: 2100,
      clock_sm_mhz: null,
      clock_memory_mhz: null,
      fan_speed_percent: null,
      pcie_rx_bytes_per_sec: null,
      pcie_tx_bytes_per_sec: null,
    },
    cpu: { name: 'Grace CPU', aggregate_percent: 25, per_core: [] },
    memory: {
      total_bytes: 128,
      used_bytes: 64,
      available_bytes: 64,
      cached_bytes: 8,
      swap_total_bytes: 0,
      swap_used_bytes: 0,
      pressure_some_avg10_percent: 0,
      gpu_estimated_bytes: null,
      gpu_memory_total_bytes: null,
      gpu_memory_used_bytes: null,
      is_unified: true,
    },
    disk: { name: 'nvme0n1', read_bytes_per_sec: 1, write_bytes_per_sec: 2 },
    network: { name: 'enp1s0', rx_bytes_per_sec: 3, tx_bytes_per_sec: 4 },
    engines,
    gpu_events: [],
  }
}

function visit(pathname: string) {
  window.history.replaceState(null, '', pathname)
}

async function configurationSettles(fetchMock: FetchMock) {
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
}

/** The metrics socket delivers one snapshot, which flushes on receipt. */
function receive(snapshot: MetricsSnapshot) {
  act(() => {
    MockWebSocket.instances[0].receive(JSON.stringify(snapshot))
    vi.advanceTimersByTime(2000)
  })
}

function region(name: string): HTMLElement {
  return screen.getByRole('region', { name })
}

/** One row of a panel's table, by the name it starts with: what its value is out
 *  of follows it. Numbers repeat across rows, so a value is looked for inside the
 *  row it belongs to. */
function row(panel: HTMLElement, name: string): HTMLElement {
  return within(panel)
    .getAllByRole('rowheader')
    .find((header) => header.querySelector('span')?.textContent === name)!
    .closest('tr')!
}

/** What a row shows now, beside the average and the peak of the window. */
function now(panel: HTMLElement, name: string): HTMLElement {
  return within(row(panel, name)).getAllByRole('cell')[0]
}

/** The chart twin of a panel, on a page of `withCharts`. */
function chart(title: string) {
  return within(region(`${title} chart`))
}

/** The engine block's six tiles as panels, tiled inside the 12×8 grid. Cache
 *  and speculative decoding are one tile on the old card and two panels here,
 *  because a panel is one metric. */
function enginePanels() {
  return [
    { id: 'prefill', type: 'engine-prefill-throughput', geometry: { x: 0, y: 0, w: 3, h: 4 } },
    { id: 'decode', type: 'engine-decode-throughput', geometry: { x: 3, y: 0, w: 3, h: 4 } },
    { id: 'latency', type: 'engine-latency', geometry: { x: 6, y: 0, w: 3, h: 4 } },
    { id: 'requests', type: 'engine-requests', geometry: { x: 9, y: 0, w: 3, h: 4 } },
    { id: 'goodput', type: 'engine-slo-goodput', geometry: { x: 0, y: 4, w: 4, h: 4 } },
    { id: 'cache', type: 'engine-cache', geometry: { x: 4, y: 4, w: 4, h: 4 } },
    { id: 'spec', type: 'engine-spec-decode', geometry: { x: 8, y: 4, w: 4, h: 4 } },
  ]
}

/** Speculative decoding, as an engine that has it enabled reports it. */
const SPEC_DECODE: Partial<EngineMetrics> = {
  spec_decode_draft_tokens_total: 400_000,
  spec_decode_accepted_tokens_total: 300_000,
  spec_decode_drafts_total: 100_000,
  spec_decode_acceptance_rate: 75,
  spec_decode_acceptance_rate_live: 71,
  spec_decode_mean_acceptance_length: 3,
}

/** The four latency means, without their percentiles. */
const LATENCY_MEANS: MetricGroup[] = ['TtftMean', 'E2eMean', 'ItlMean', 'TpotMean']

beforeEach(() => {
  MockWebSocket.instances = []
  window.localStorage.clear()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  visit('/pages/engines')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the engine panels on a grid page', () => {
  it('renders each metric from the followed engine', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(enginePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA)]))

    const prefill = region('Prefill throughput')
    expect(within(prefill).getByText('3,000')).toBeInTheDocument()
    expect(within(prefill).getByText('2,500')).toBeInTheDocument()
    expect(within(prefill).getByText('Processed')).toBeInTheDocument()

    const decode = region('Decode throughput')
    expect(within(decode).getByText('120.0')).toBeInTheDocument()
    expect(within(decode).getByText('Generated')).toBeInTheDocument()

    const latency = region('Latency')
    expect(within(latency).getByText('210')).toBeInTheDocument()
    expect(within(latency).getByText('4.20')).toBeInTheDocument()
    expect(within(latency).getByText('6.5')).toBeInTheDocument()

    const requests = region('Requests')
    expect(within(now(requests, 'Active')).getByText('3')).toBeInTheDocument()
    expect(within(requests).getByText('900')).toBeInTheDocument()
    // Swapped and preempted stay hidden while they are zero.
    expect(within(requests).queryByText('Swapped')).not.toBeInTheDocument()

    // Goodput falls back to the backend's percentages while the engine ships
    // no histogram buckets, and the combined figure is the worst of the three.
    const goodput = region('SLO goodput')
    expect(within(goodput).getByText('Combined')).toBeInTheDocument()
    // Combined is the worst of the three dimensions, so it reads as E2E's own
    // figure — the same number twice, deliberately.
    expect(within(goodput).getAllByText('97.0')).toHaveLength(2)
    expect(within(goodput).getByText('99.0')).toBeInTheDocument()
    expect(within(goodput).getByText('TTFT ≤ 500 ms')).toBeInTheDocument()
    expect(within(goodput).getByText('E2E ≤ 5 s')).toBeInTheDocument()

    const cache = region('Cache')
    expect(within(cache).getByText('42')).toBeInTheDocument()
    expect(within(cache).getByText('55')).toBeInTheDocument()
    expect(within(cache).getByText('2M')).toBeInTheDocument()

    // This engine is not speculating, so the panel says so rather than
    // rendering a section of dashes.
    expect(
      within(region('Speculative decoding')).getByText(
        'This engine is not using speculative decoding.',
      ),
    ).toBeInTheDocument()

    // Every panel on the page is implemented — no slot-keeping placeholders.
    expect(screen.queryByText('This panel is not available yet.')).not.toBeInTheDocument()
    // A backend older than the declaration reported every group: no tile says
    // otherwise.
    expect(screen.queryByText('not reported')).not.toBeInTheDocument()

    // One engine on the host: nothing to tell apart, so no panel wears its
    // name or its provider mark.
    expect(within(region('Latency')).queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByText('vLLM localhost:8000')).not.toBeInTheDocument()
  })

  it('says which engine it is and what it is serving', async () => {
    // The identity the fixed dashboard carried in its engine header, now a
    // panel of its own — placed once, rather than repeated on all six metric
    // panels an operator would then read the same model name off.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'who', type: 'engine-status', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {
          model: {
            ...modelNamed('Qwen/Qwen3-8B', 'Qwen'),
            parameter_size: '8B',
            quantization: 'AWQ',
            precision: 'bf16',
          },
          gpu_indexes: [0, 1],
        }),
      ]),
    )

    const status = region('Engine')
    // The organization prefix goes: the provider mark beside it already says it.
    expect(within(status).getByText('Qwen3-8B')).toBeInTheDocument()
    expect(within(status).getByRole('img', { name: 'Qwen' })).toBeInTheDocument()
    expect(within(status).getByText('Serving')).toBeInTheDocument()

    // The deployment and the weights, each omitted rather than dashed when the
    // backend did not report it.
    for (const tag of ['vLLM', 'Direct', 'GPU 0+1', '8B', 'AWQ', 'bf16']) {
      expect(within(status).getByText(tag), tag).toBeInTheDocument()
    }
  })

  /** The Engine panel of one engine. */
  async function identityOf(engine: EngineSnapshot) {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'who', type: 'engine-status', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })
    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [engine]))
    return region('Engine')
  }

  const SERVED = {
    ...modelNamed('qwen4-35b-a3b', 'Qwen'),
    served_name: 'qwen4-35b-a3b',
    official_name: 'Qwen4-35B-A3B',
  }

  it('has the official name for its headline, and the served one as the model ID', async () => {
    const status = await identityOf(makeEngine(ALPHA, { engine_type: 'Infernix', model: SERVED }))

    expect(within(status).getByText('Qwen4-35B-A3B')).toBeInTheDocument()
    const id = within(status).getByText('qwen4-35b-a3b').parentElement!
    expect(id).toHaveTextContent('Model ID qwen4-35b-a3b')
    expect(id.title).toBe('qwen4-35b-a3b')
    expect(within(status).getByText('Provider').nextElementSibling).toHaveTextContent('Qwen')
    expect(within(status).getByRole('img', { name: 'Qwen' })).toHaveAttribute('src', avatarOf('Qwen'))
  })

  it('says one name once', async () => {
    const status = await identityOf(
      makeEngine(ALPHA, { model: { ...SERVED, served_name: 'Qwen4-35B-A3B' } }),
    )
    expect(within(status).getByText('Qwen4-35B-A3B')).toBeInTheDocument()
    expect(within(status).queryByText(/Model ID/)).not.toBeInTheDocument()
  })

  it('stands the engine\'s own mark in for a picture that fails to load', async () => {
    const status = await identityOf(makeEngine(ALPHA, { model: SERVED }))
    fireEvent.error(within(status).getByRole('img', { name: 'Qwen' }))

    expect(within(status).queryByRole('img', { name: 'Qwen' })).not.toBeInTheDocument()
    expect(status.querySelector('img')).toHaveAttribute('src', '/icons/vllm.svg')
    expect(within(status).getByText('Qwen4-35B-A3B')).toBeInTheDocument()
  })

  it.each([
    ['nothing is known of', { served_name: 'our-own-v2', official_name: null }],
    ['an older backend reports', {}],
  ])('names a model %s as it is served, under the engine\'s own mark', async (_, names) => {
    const model = { ...modelNamed('our-own-v2', 'Qwen'), hf_org: null, avatar_url: null, ...names }
    const status = await identityOf(makeEngine(ALPHA, { model }))

    expect(within(status).getAllByText('our-own-v2')).toHaveLength(1)
    expect(within(status).queryByText(/Model ID|Provider/)).not.toBeInTheDocument()
    expect(status.querySelector('img')).toHaveAttribute('src', '/icons/vllm.svg')
  })

  it.each([
    ['Stopped', 'Stopped'],
    ['Loading', 'Loading'],
  ] as const)('keeps the identity of an engine that is %s', async (type, words) => {
    const status = await identityOf(makeEngine(ALPHA, { model: SERVED, status: { type } }))
    expect(within(status).getByText(words)).toBeInTheDocument()
    expect(within(status).getByText('Qwen4-35B-A3B')).toBeInTheDocument()
    expect(within(status).getByRole('img', { name: 'Qwen' })).toBeInTheDocument()
  })

  // The engine chip's icon is the engine type's own — the status panel used
  // to show vLLM's on every engine.
  it.each([
    ['Vllm', 'vLLM', '/icons/vllm.svg'],
    ['Sglang', 'SGLang', '/icons/sglang.svg'],
    ['LlamaCpp', 'llama.cpp', '/icons/llamacpp.svg'],
    ['Infernix', 'infernix', '/icons/infernix.svg'],
    ['Hibana', 'Hibana', '/icons/hibana.svg'],
    ['Basalt', 'Basalt', '/icons/basalt.svg'],
    ['TensorRtLlm', 'TensorRT-LLM', '/icons/tensorrt-llm.svg'],
    ['TensorFold', 'TensorFold', '/icons/tensorfold.svg'],
    ['Dgpp', 'DGPP', '/icons/dgpp.svg'],
    ['NemoChonk', 'NemoChonk', '/icons/nemochonk.svg'],
  ] as const)('shows a %s engine under its own name and icon', async (engineType, name, icon) => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'who', type: 'engine-status', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA, { engine_type: engineType })]))

    const chip = within(region('Engine')).getByText(name).parentElement
    expect(chip?.querySelector('img')?.getAttribute('src')).toBe(icon)
  })

  it('says an engine has no model rather than showing an empty identity', async () => {
    // The auth-gated case: /v1/models is refused, so the engine is up and
    // reporting metrics with nothing to say about what it is serving.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'who', type: 'engine-status', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA, { model: null })]))

    const status = region('Engine')
    // The absence is the headline, and the engine is still described as
    // serving — it has metrics, only its model could not be read.
    expect(within(status).getByText('No model loaded')).toBeInTheDocument()
    expect(within(status).getByText('Serving')).toBeInTheDocument()
  })

  const AUTH_WARNING =
    'Engine requires authentication — configure the provider API key to read the model name.'

  it('warns beside the fallback name when /v1/models rejects the dashboard', async () => {
    // Issue #90: the engine's /v1/models is auth-gated and the dashboard has
    // no key. The name recovered from the launch command line still shows —
    // it is the best guess there is — but the warning says it is only a
    // guess, and what to configure to make it not one.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'who', type: 'engine-status', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {
          model: modelNamed('google/gemma-4-31B-it', 'google'),
          model_metadata_error: 'AuthRequired',
        }),
      ]),
    )

    const status = region('Engine')
    expect(within(status).getByText('gemma-4-31B-it')).toBeInTheDocument()
    expect(within(status).getByText(AUTH_WARNING)).toBeInTheDocument()
    // The engine itself is fine — metrics flow, so it still reads as serving.
    expect(within(status).getByText('Serving')).toBeInTheDocument()
    expect(within(status).getByText(', name not confirmed')).toBeInTheDocument()
  })

  it('says what an engine that does not answer failed on', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'status', type: 'engine-status', geometry: { x: 0, y: 0, w: 4, h: 3 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    const message = 'error sending request: tcp connect error: Connection refused (os error 111)'
    receive(makeSnapshot(1000, [makeEngine(ALPHA, { status: { type: 'Error', message } })]))

    const status = region('Engine')
    expect(within(status).getByText('Health check failed')).toBeInTheDocument()
    expect(within(status).getByRole('alert')).toHaveTextContent('Connection refused (os error 111)')
    expect(within(status).getByRole('alert')).toHaveAttribute('title', message)
  })

  it('lets the auth warning stand alone when no name resolved at all', async () => {
    // No command-line hint either: nothing resolved, but "unavailable" is a
    // better headline than "no model loaded" — the model may well be loaded,
    // only its name is unreadable without the key.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'who', type: 'engine-status', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, { model: null, model_metadata_error: 'AuthRequired' }),
      ]),
    )

    const status = region('Engine')
    expect(within(status).getByText('Model name unavailable')).toBeInTheDocument()
    expect(within(status).getByText(AUTH_WARNING)).toBeInTheDocument()
    expect(within(status).queryByText('No model loaded')).not.toBeInTheDocument()
  })

  it('does not warn when metadata resolved, or failed for non-auth reasons', async () => {
    // A key would not fix an unreachable /v1/models, so no warning may send
    // the operator configuring one. The resolved case is the everyday one:
    // nothing to warn about at all.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'who', type: 'engine-status', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, { model_metadata_error: 'Unavailable' }),
      ]),
    )

    const status = region('Engine')
    expect(within(status).getByText('Qwen3-8B')).toBeInTheDocument()
    expect(within(status).queryByText(AUTH_WARNING)).not.toBeInTheDocument()

    // Metadata resolves once the key is configured — the warning clears.
    receive(makeSnapshot(2000, [makeEngine(ALPHA, { model_metadata_error: null })]))
    expect(within(region('Engine')).queryByText(AUTH_WARNING)).not.toBeInTheDocument()
  })

  /** What the overview's rows say, cell by cell. */
  function overviewRows(panel: HTMLElement): string[][] {
    const [, ...rows] = within(
      within(panel).getByRole('group', { name: 'Engines' }),
    ).getAllByRole('row')
    return rows.map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent ?? ''),
    )
  }

  it('sums every engine on the host into one overview', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'all', type: 'engines-overview', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {}, { tokens_per_sec: 120, active_requests: 3, queued_requests: 1 }),
        makeEngine(
          BETA,
          { model: modelNamed('meta-llama/Llama-3.1-8B', 'meta-llama') },
          { tokens_per_sec: 640, active_requests: 4, queued_requests: 2 },
        ),
      ]),
    )

    const all = region('All engines')
    expect(within(all).getByText('2 of 2 running')).toBeInTheDocument()
    // Throughput and counts sum: concurrent workers compose additively. Each
    // engine then has its own figures under the total.
    expect(overviewRows(all).map((row) => row.slice(0, 4))).toEqual([
      ['All engines', '760.0', '7', '3'],
      ['Qwen3-8BvLLM localhost:8000', '120.0', '3', '1'],
      ['Llama-3.1-8BvLLM localhost:8001', '640.0', '4', '2'],
    ])
  })

  it('shows the last figures of an engine that refuses the dashboard nowhere', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'all', type: 'engines-overview', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {}, { tokens_per_sec: 120 }),
        makeEngine(BETA, { metrics_error: 'AuthRequired' }, { tokens_per_sec: 640 }),
      ]),
    )

    // Said once for the row, not in every column of it.
    const rows = overviewRows(region('All engines'))
    expect(rows[2]).toEqual(['Qwen3-8BvLLM localhost:8001', 'Not reported'])
    expect(rows[0][1]).toBe('120.0')
  })

  it('tells an engine that has not answered yet from one that reports nothing', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'all', type: 'engines-overview', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        declaring(ALPHA, INFERNIX_GROUPS, IDLE),
        makeEngine(BETA, { metric_groups: [] }, IDLE),
      ]),
    )

    const all = region('All engines')
    const rows = overviewRows(all)
    expect(rows[0].slice(0, 4)).toEqual(['All engines', 'no reading yet', '0', '0'])
    expect(rows[1].slice(1, 4)).toEqual(['no reading yet', '0', '0'])
    expect(rows[2][1]).toBe('Not reported')
    // The chart has its place before the first reading, and is empty until then.
    expect(within(all).getByText('Decode throughput, all engines')).toBeInTheDocument()
    expect(within(all).getByTestId('chart-series-Decode')).toHaveAttribute('data-values', '')
  })

  it('has no place for a chart on a host where nothing reports throughput', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'all', type: 'engines-overview', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, { metric_groups: ['KvCache'] }),
        makeEngine(BETA, { metrics_off: '--metrics', metrics: null }),
      ]),
    )

    expect(within(region('All engines')).queryByTestId('chart')).not.toBeInTheDocument()
  })

  it('charts the total from the engines that report, never a silent one', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'all', type: 'engines-overview', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    // Beta's metrics endpoint refuses the dashboard, so the rate it still
    // carries is its last good reading, not what it is doing now.
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {}, { tokens_per_sec: 120 }),
        makeEngine(BETA, { metrics_error: 'AuthRequired' }, { tokens_per_sec: 640 }),
      ]),
    )

    const decode = within(region('All engines')).getByTestId('chart-series-Decode')
    expect(decode).toHaveAttribute('data-values', '120')
  })

  it('keeps every charted total when an engine leaves', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'all', type: 'engines-overview', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {}, { tokens_per_sec: 120 }),
        makeEngine(BETA, {}, { tokens_per_sec: 640 }),
      ]),
    )
    receive(makeSnapshot(2000, [makeEngine(ALPHA, {}, { tokens_per_sec: 130 })]))

    // The first point is what both engines did then; Beta leaving changes
    // only what comes after it.
    const decode = within(region('All engines')).getByTestId('chart-series-Decode')
    expect(decode).toHaveAttribute('data-values', '760,130')
  })

  it('says the host is running nothing rather than summing zero engines', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'all', type: 'engines-overview', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, []))

    expect(
      within(region('All engines')).getByText('No inference engine is running on this host. This panel fills when one starts.'),
    ).toBeInTheDocument()
  })

  it('names the engine when it says one is not speculating', async () => {
    // On a page holding two engines, "this engine" would not say which.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'alpha-spec',
          type: 'engine-spec-decode',
          title: 'Alpha speculation',
          binding: { kind: 'engine', endpoint: ALPHA },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
        {
          id: 'beta-spec',
          type: 'engine-spec-decode',
          title: 'Beta speculation',
          binding: { kind: 'engine', endpoint: BETA },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA, {}, SPEC_DECODE), makeEngine(BETA)]))

    expect(within(region('Alpha speculation')).getByText('75')).toBeInTheDocument()
    expect(
      within(region('Beta speculation')).getByText(
        'vLLM localhost:8001 is not using speculative decoding.',
      ),
    ).toBeInTheDocument()
  })

  it('shows speculative decoding once the engine has drafted tokens', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(enginePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA, {}, SPEC_DECODE)]))

    const spec = region('Speculative decoding')
    expect(within(now(spec, 'TAR')).getByText('75')).toBeInTheDocument()
    expect(within(now(spec, 'TAR live')).getByText('71')).toBeInTheDocument()
    expect(within(spec).getByText('300K')).toBeInTheDocument()
    expect(within(spec).getByText('400K')).toBeInTheDocument()
  })

  it('charts each panel’s own series over the panel’s window', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(withCharts(enginePanels())) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA)]))
    receive(makeSnapshot(2000, [makeEngine(ALPHA, {}, { tokens_per_sec: 140, ttft_ms: 250 })]))

    expect(chart('Decode throughput').getByTestId('chart-series-Live')).toHaveAttribute(
      'data-values',
      '120,140',
    )
    expect(chart('Latency').getByTestId('chart-series-TTFT')).toHaveAttribute(
      'data-values',
      '210,250',
    )
    expect(chart('Cache').getByTestId('chart-series-KV cache')).toHaveAttribute(
      'data-values',
      '42,42',
    )
    // The totals no line is drawn of stand under the charts.
    expect(chart('Cache').getByText('Prefix queries')).toBeInTheDocument()
    expect(chart('Requests').getByText('900')).toBeInTheDocument()
  })

  it('shows two engines side by side when the panels are pinned to them', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument(withCharts([
        {
          id: 'alpha',
          type: 'engine-decode-throughput',
          title: 'Alpha decode',
          binding: { kind: 'engine', endpoint: ALPHA },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
        {
          id: 'beta',
          type: 'engine-decode-throughput',
          title: 'Beta decode',
          binding: { kind: 'engine', endpoint: BETA },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ])),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {}, { tokens_per_sec: 120 }),
        makeEngine(BETA, { model: modelNamed('meta-llama/Llama-3.1-8B', 'meta-llama') }, { tokens_per_sec: 640 }),
      ]),
    )

    // Both engines are on screen at once, each panel showing its own — value
    // and chart series, so no panel is reading the other engine's history.
    const alpha = region('Alpha decode')
    expect(within(alpha).getByText('120.0')).toBeInTheDocument()
    expect(chart('Alpha decode').getByTestId('chart-series-Live')).toHaveAttribute('data-values', '120')

    const beta = region('Beta decode')
    expect(within(beta).getByText('640.0')).toBeInTheDocument()
    expect(chart('Beta decode').getByTestId('chart-series-Live')).toHaveAttribute('data-values', '640')

    // With several engines each panel names the one it is showing…
    expect(within(alpha).getByText('Qwen3-8B, vLLM localhost:8000')).toBeInTheDocument()
    expect(within(beta).getByText('Llama-3.1-8B, vLLM localhost:8001')).toBeInTheDocument()

    // …and marks whose model it is serving, which is the half of the identity
    // two engines on localhost do not carry in their endpoints.
    expect(within(alpha).getByRole('img', { name: 'Qwen' })).toHaveAttribute(
      'src',
      avatarOf('Qwen'),
    )
    expect(within(beta).getByRole('img', { name: 'meta-llama' })).toHaveAttribute(
      'src',
      avatarOf('meta-llama'),
    )
  })

  it('marks a provisional model name on the identity row too', async () => {
    // The identity row a metric panel wears on a multi-engine host has no
    // room for the warning's words, so it wears a mark carrying them — a
    // panel must not present the command-line fallback as settled identity
    // anywhere the name shows.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'alpha',
          type: 'engine-decode-throughput',
          title: 'Alpha decode',
          binding: { kind: 'engine', endpoint: ALPHA },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
        {
          id: 'beta',
          type: 'engine-decode-throughput',
          title: 'Beta decode',
          binding: { kind: 'engine', endpoint: BETA },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA),
        makeEngine(BETA, {
          model: modelNamed('meta-llama/Llama-3.1-8B', 'meta-llama'),
          model_metadata_error: 'AuthRequired',
        }),
      ]),
    )

    // Only the engine whose metadata was refused wears the mark.
    expect(within(region('Beta decode')).getByLabelText(AUTH_WARNING)).toBeInTheDocument()
    expect(within(region('Alpha decode')).queryByLabelText(AUTH_WARNING)).not.toBeInTheDocument()
  })

  it('keeps the slot of a panel pinned to an engine that is gone, naming it', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'moved',
          type: 'engine-latency',
          binding: { kind: 'engine', endpoint: 'http://localhost:9999' },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
        { id: 'requests', type: 'engine-requests', geometry: { x: 6, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA)]))

    // The endpoint the operator pinned is named, never substituted — and the
    // neighbour still renders, so the page did not break or reflow.
    expect(
      within(region('Latency')).getByText('No engine at http://localhost:9999. Pick another source in the panel settings.'),
    ).toBeInTheDocument()
    expect(within(region('Requests')).getByText('900')).toBeInTheDocument()
  })

  it('degrades to an empty state on a host running no engines', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(enginePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, []))

    // Every panel keeps its slot and says why it is empty; nothing breaks the
    // page, which is what keeps the dashboard useful for hardware alone.
    expect(screen.getAllByText('No inference engine is running on this host. This panel fills when one starts.')).toHaveLength(7)
  })

  it('tells an engine that is still starting apart from one that is not running', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'starting',
          type: 'engine-decode-throughput',
          title: 'Starting',
          binding: { kind: 'engine', endpoint: ALPHA },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
        {
          id: 'stopped',
          type: 'engine-decode-throughput',
          title: 'Stopped',
          binding: { kind: 'engine', endpoint: BETA },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, { status: { type: 'Loading' }, metrics: null }),
        makeEngine(BETA, { status: { type: 'Stopped' } }),
      ]),
    )

    expect(
      within(region('Starting')).getByText('vLLM localhost:8000 has no metrics yet.'),
    ).toBeInTheDocument()
    expect(
      within(region('Stopped')).getByText('vLLM localhost:8001 is not running.'),
    ).toBeInTheDocument()
  })

  it('waits quietly before the first snapshot, then fills in when it arrives', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(enginePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)

    expect(screen.getAllByText('Waiting for metrics')).toHaveLength(7)

    // The first snapshot must not trip the changed-hook-count trap.
    receive(makeSnapshot(1000, [makeEngine(ALPHA)]))
    expect(screen.queryByText('Waiting for metrics')).not.toBeInTheDocument()
    expect(within(region('Decode throughput')).getByText('120.0')).toBeInTheDocument()
  })
})

// What an engine reports is declared on its snapshot (ADR-0004, #128). Only
// vLLM exists yet and it reports every group, so these specs hand the panels
// snapshots that declare a partial set — exactly what the next engine type's
// adapter will put on the wire.
describe('an engine that does not report a panel’s metric group', () => {
  /** What each engine metric panel says, bound to an engine reporting nothing. */
  const NOT_REPORTED: Partial<Record<PanelType, string>> = {
    'engine-prefill-throughput': 'vLLM localhost:8000 does not report throughput or TTFT mean.',
    'engine-decode-throughput': 'vLLM localhost:8000 does not report throughput or TPOT mean.',
    'engine-latency':
      'vLLM localhost:8000 does not report latency means, latency percentiles or queue time.',
    'engine-slo-goodput': 'vLLM localhost:8000 does not report latency percentiles.',
    'engine-requests': 'vLLM localhost:8000 does not report requests or preemptions.',
    'engine-cache': 'vLLM localhost:8000 does not report KV cache or prefix cache.',
    'engine-spec-decode': 'vLLM localhost:8000 does not report speculative decoding.',
    'engine-experts': 'vLLM localhost:8000 does not report expert placement.',
    'engine-expert-activity': 'vLLM localhost:8000 does not report expert activity.',
  }

  beforeEach(() => gridSubstitute.reset())

  it('keeps every engine metric panel’s slot and says so, naming the engine type', async () => {
    // Held against the vocabulary, so a panel type added later that shows
    // engine metrics is in this spec the moment it declares its groups.
    expect(metricPanels.map((p) => p.type).sort()).toEqual(Object.keys(NOT_REPORTED).sort())

    const fetchMock = serveConfiguration({
      document: storedDocument([
        ...metricPanels,
        { id: 'who', type: 'engine-status', geometry: { x: 0, y: 6, w: 6, h: 2 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA, { metric_groups: [] })]))

    for (const { id, type, geometry } of metricPanels) {
      const panel = region(defaultPanelTitle(type))
      expect(within(panel).getByText(NOT_REPORTED[type]!), type).toBeInTheDocument()
      // Never a zero or a dash in the group's place, and never a chart of one.
      expect(within(panel).queryByText('--'), type).not.toBeInTheDocument()
      expect(within(panel).queryByText('0'), type).not.toBeInTheDocument()
      expect(within(panel).queryByTestId('chart'), type).not.toBeInTheDocument()
      // The slot is the one the operator authored; nothing reflowed around it.
      expect(gridSubstitute.geometry().get(id), type).toEqual(geometry)
    }

    // The engine's identity is not a metric group: it still says what it is.
    expect(within(region('Engine')).getByText('Qwen3-8B')).toBeInTheDocument()
  })

  it('says so beside a neighbour that does report, naming whose limitation it is', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'alpha',
          type: 'engine-cache',
          title: 'Alpha cache',
          binding: { kind: 'engine', endpoint: ALPHA },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
        {
          id: 'beta',
          type: 'engine-cache',
          title: 'Beta cache',
          binding: { kind: 'engine', endpoint: BETA },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA),
        makeEngine(BETA, { metric_groups: ['Throughput', 'ActiveRequests'] }),
      ]),
    )

    expect(within(region('Alpha cache')).getByText('42')).toBeInTheDocument()
    expect(
      within(region('Beta cache')).getByText(
        'vLLM localhost:8001 does not report KV cache or prefix cache.',
      ),
    ).toBeInTheDocument()
    expect(gridSubstitute.geometry().get('alpha')).toEqual({ x: 0, y: 0, w: 6, h: 4 })
    expect(gridSubstitute.geometry().get('beta')).toEqual({ x: 6, y: 0, w: 6, h: 4 })
  })

  it('says so rather than "no metrics yet" — the group is not coming', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'spec', type: 'engine-spec-decode', geometry: { x: 0, y: 0, w: 6, h: 4 } },
        { id: 'decode', type: 'engine-decode-throughput', geometry: { x: 6, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {
          status: { type: 'Loading' },
          metrics: null,
          metric_groups: ['Throughput'],
        }),
      ]),
    )

    // The unreported group says so in every state of the engine; the reported
    // one keeps today's "not yet", which will pass.
    expect(
      within(region('Speculative decoding')).getByText(
        'vLLM localhost:8000 does not report speculative decoding.',
      ),
    ).toBeInTheDocument()
    expect(
      within(region('Decode throughput')).getByText('vLLM localhost:8000 has no metrics yet.'),
    ).toBeInTheDocument()
  })

  it('keeps the slot of each latency tile that is not reported, and says so', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument(withCharts([
        { id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ])),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA, { metric_groups: LATENCY_MEANS })]))

    const latency = region('Latency')
    // The means are all there, under their plain names in the average mode…
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(within(now(latency, 'E2E')).getByText('4.20')).toBeInTheDocument()
    expect(within(now(latency, 'ITL')).getByText('9')).toBeInTheDocument()
    // …while queue time and the batch size keep their slots and say they are
    // not reported, rather than being dashed or left out.
    expect(within(now(latency, 'Queue')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'Batch')).getByText('not reported')).toBeInTheDocument()
    expect(within(latency).queryByText('--')).not.toBeInTheDocument()
    expect(chart('Latency').queryByTestId('chart-series-Queue')).not.toBeInTheDocument()
    expect(chart('Latency').getByTestId('chart-series-TTFT')).toHaveAttribute('data-values', '210')
  })

  it('shows the mean, labelled as the mean, in a percentile mode on a means-only engine', async () => {
    window.localStorage.setItem('spark-dashboard:latency-mode', 'p95')
    const fetchMock = serveConfiguration({
      document: storedDocument(withCharts([
        { id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ])),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, { metric_groups: [...LATENCY_MEANS, 'QueueTime', 'BatchSize'] }),
      ]),
    )

    const latency = region('Latency')
    // The header still names p95; each figure says it is the mean instead —
    // the mean TTFT (210), never the p95 the snapshot also happens to carry.
    expect(within(latency).getByRole('combobox', { name: 'Statistic display mode' })).toHaveValue(
      'p95',
    )
    for (const label of ['TTFT mean', 'E2E mean', 'ITL mean', 'TPOT mean']) {
      expect(within(latency).getByText(label), label).toBeInTheDocument()
    }
    expect(within(latency).queryByText('TTFT')).not.toBeInTheDocument()
    expect(within(latency).getByText('210')).toBeInTheDocument()
    expect(within(latency).queryByText('400')).not.toBeInTheDocument()
    // The chart draws the mean's own series, under the same label.
    expect(chart('Latency').getByTestId('chart-series-TTFT mean')).toHaveAttribute(
      'data-values',
      '210',
    )
    // Queue time and batch size are reported here, and read as they always have.
    expect(within(latency).getByText('Queue')).toBeInTheDocument()
    expect(within(latency).getByText('6.5')).toBeInTheDocument()
  })

  it('keeps percentile headings on an engine that reports percentiles', async () => {
    // vLLM's own behavior in a percentile mode, pinned beside the fallback.
    window.localStorage.setItem('spark-dashboard:latency-mode', 'p95')
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA, { metric_groups: [...METRIC_GROUPS] })]))

    const latency = region('Latency')
    expect(within(latency).getByText('TTFT p95')).toBeInTheDocument()
    expect(within(latency).getByText('400')).toBeInTheDocument()
    expect(within(latency).queryByText('TTFT mean')).not.toBeInTheDocument()
  })

  it('says SLO goodput is not reported by an engine with means but no percentiles', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'goodput', type: 'engine-slo-goodput', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA, { metric_groups: LATENCY_MEANS })]))

    const goodput = region('SLO goodput')
    expect(
      within(goodput).getByText('vLLM localhost:8000 does not report latency percentiles.'),
    ).toBeInTheDocument()
    // Not the backend's goodput figures, which this snapshot still carries.
    expect(within(goodput).queryByText('97.0')).not.toBeInTheDocument()
  })

  it('says SLO goodput is not reported by an engine with TTFT’s p50 and p95 but no histogram', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'goodput', type: 'engine-slo-goodput', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [declaring(ALPHA, ['RequestTotal', 'TtftPercentiles'])]))

    // Not "does not report latency percentiles": it reports TTFT's p50 and p95.
    expect(
      within(region('SLO goodput')).getByText('vLLM localhost:8000 does not report SLO goodput.'),
    ).toBeInTheDocument()
  })

  it('keeps the slots of the cache half the engine does not report, and says so', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument(withCharts([
        {
          id: 'prefix',
          type: 'engine-cache',
          title: 'Prefix only',
          binding: { kind: 'engine', endpoint: ALPHA },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
        {
          id: 'kv',
          type: 'engine-cache',
          title: 'KV only',
          binding: { kind: 'engine', endpoint: BETA },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ])),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, { metric_groups: ['PrefixCache'] }),
        makeEngine(BETA, { metric_groups: ['KvCache'] }),
      ]),
    )

    // Each half reads as before; the other keeps its slots, says it is not
    // reported — not the value this snapshot happens to carry — and draws no line.
    const prefix = region('Prefix only')
    expect(within(now(prefix, 'Prefix hit')).getByText('55')).toBeInTheDocument()
    expect(within(now(prefix, 'Prefix queries')).getByText('2M')).toBeInTheDocument()
    expect(within(now(prefix, 'KV cache')).getByText('not reported')).toBeInTheDocument()
    expect(within(prefix).queryByText('42')).not.toBeInTheDocument()
    expect(chart('Prefix only').queryByTestId('chart-series-KV cache')).not.toBeInTheDocument()
    expect(chart('Prefix only').getByTestId('chart-series-Prefix hit')).toBeInTheDocument()

    const kv = region('KV only')
    expect(within(now(kv, 'KV cache')).getByText('42')).toBeInTheDocument()
    expect(within(now(kv, 'Prefix hit')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(kv, 'Prefix queries')).getByText('not reported')).toBeInTheDocument()
    expect(within(kv).queryByText('55')).not.toBeInTheDocument()
    expect(chart('KV only').queryByTestId('chart-series-Prefix hit')).not.toBeInTheDocument()
    expect(chart('KV only').getByTestId('chart-series-KV cache')).toBeInTheDocument()
  })

  it('changes nothing for an engine that declares every group', async () => {
    // What vLLM puts on the wire. Rendered exactly as the older backend's
    // snapshot without the field is in the specs above.
    const fetchMock = serveConfiguration({ document: storedDocument(enginePanels()) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA, { metric_groups: [...METRIC_GROUPS] })]))

    expect(screen.queryByText(/does not report/)).not.toBeInTheDocument()
    expect(screen.queryByText('not reported')).not.toBeInTheDocument()
    expect(within(region('Decode throughput')).getByText('120.0')).toBeInTheDocument()
    expect(within(region('Latency')).getByText('Queue')).toBeInTheDocument()
    expect(within(region('Latency')).getByText('6.5')).toBeInTheDocument()
    expect(within(region('Cache')).getByText('42')).toBeInTheDocument()
    expect(within(region('SLO goodput')).getByText('99.0')).toBeInTheDocument()
    // Speculative decoding is reported, and this engine is not configured for
    // it — which the panel says exactly as it did before groups existed.
    expect(
      within(region('Speculative decoding')).getByText(
        'This engine is not using speculative decoding.',
      ),
    ).toBeInTheDocument()
  })
})

// The grain of a metric group is the tile (#142): a panel some of whose groups
// are reported shows those, and every tile of a group that is not keeps its
// slot and says so — so a panel's tiles are the same whichever engine it shows.
describe('a tile whose metric group is not reported', () => {
  beforeEach(() => gridSubstitute.reset())

  async function showEngine(engine: EngineSnapshot, panels: readonly StoredPanel[] = enginePanels()) {
    const fetchMock = serveConfiguration({ document: storedDocument(panels) })
    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [engine]))
  }

  it('says which tiles an infernix-shaped engine does not report, and shows the rest', async () => {
    await showEngine(declaring(ALPHA, INFERNIX_GROUPS), withCharts(enginePanels()))

    const latency = region('Latency')
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(within(now(latency, 'E2E')).getByText('4.20')).toBeInTheDocument()
    expect(within(now(latency, 'Queue')).getByText('12')).toBeInTheDocument()
    expect(within(now(latency, 'ITL')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'TPOT')).getByText('8')).toBeInTheDocument()
    expect(within(now(latency, 'Batch')).getByText('not reported')).toBeInTheDocument()
    expect(chart('Latency').getByTestId('chart-series-TTFT')).toBeInTheDocument()
    expect(chart('Latency').getByTestId('chart-series-TPOT')).toBeInTheDocument()

    // Its decode counters give the per-request decode speed.
    const decode = region('Decode throughput')
    expect(within(now(decode, 'Per request')).getByText('40.0')).toBeInTheDocument()
    expect(chart('Decode throughput').getByTestId('chart-series-Per request')).toBeInTheDocument()

    const requests = region('Requests')
    expect(within(now(requests, 'Active')).getByText('3')).toBeInTheDocument()
    expect(within(now(requests, 'Total')).getByText('900')).toBeInTheDocument()

    const cache = region('Cache')
    expect(within(cache).getByText('42')).toBeInTheDocument()
    expect(within(cache).getByText('55')).toBeInTheDocument()
    expect(within(cache).queryByText('not reported')).not.toBeInTheDocument()
  })

  it('shows a Hibana-shaped engine its TTFT p50 and p95, and says the rest of its TTFT is not reported', async () => {
    // Hibana computes a TTFT p50 and p95 itself, with no mean and no
    // histogram behind them: no p99, buckets or goodput.
    const hibana = { ...declaring(ALPHA, HIBANA_GROUPS), engine_type: 'Hibana' as const }
    window.localStorage.setItem('spark-dashboard:latency-mode', 'p95')
    await showEngine(hibana, withCharts(enginePanels()))

    const latency = region('Latency')
    expect(within(now(latency, 'TTFT p95')).getByText('400')).toBeInTheDocument()
    expect(chart('Latency').getByTestId('chart-series-TTFT p95')).toHaveAttribute('data-values', '400')
    for (const name of ['E2E p95', 'Queue', 'ITL p95', 'TPOT p95', 'Batch']) {
      expect(within(now(latency, name)).getByText('not reported'), name).toBeInTheDocument()
    }

    // Goodput is read off a histogram, and Hibana keeps none for any latency:
    // the whole panel says so, with no figure in it.
    const goodput = region('SLO goodput')
    expect(
      within(goodput).getByText('Hibana localhost:8000 does not report SLO goodput.'),
    ).toBeInTheDocument()
    expect(within(goodput).queryByRole('rowheader')).not.toBeInTheDocument()

    const requests = region('Requests')
    expect(within(now(requests, 'Active')).getByText('3')).toBeInTheDocument()
    expect(within(now(requests, 'Queued')).getByText('1')).toBeInTheDocument()
    expect(within(now(requests, 'Total')).getByText('900')).toBeInTheDocument()
  })

  it.each(['p99', 'avg'] as const)(
    'says a Hibana-shaped engine does not report its TTFT %s, rather than show another statistic',
    async (mode) => {
      window.localStorage.setItem('spark-dashboard:latency-mode', mode)
      await showEngine({ ...declaring(ALPHA, HIBANA_GROUPS), engine_type: 'Hibana' }, withCharts(enginePanels()))

      // Nothing else of the panel is reported either, so it says so once.
      const missing = mode === 'avg' ? 'TTFT mean' : 'TTFT p99'
      expect(
        within(region('Latency')).getByText(new RegExp(`does not report ${missing}, `)),
      ).toBeInTheDocument()
      expect(within(region('Latency')).queryByText('400')).not.toBeInTheDocument()
      expect(chart('Latency').queryByTestId('chart')).not.toBeInTheDocument()
    },
  )

  it('says which tiles an SGLang-shaped engine does not report, and shows the rest', async () => {
    await showEngine(declaring(ALPHA, SGLANG_GROUPS), withCharts(enginePanels()))

    const latency = region('Latency')
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(within(now(latency, 'E2E')).getByText('4.20')).toBeInTheDocument()
    expect(within(now(latency, 'ITL')).getByText('9')).toBeInTheDocument()
    expect(within(now(latency, 'Queue')).getByText('12')).toBeInTheDocument()
    expect(within(now(latency, 'TPOT')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'Batch')).getByText('not reported')).toBeInTheDocument()
    // No TPOT line, while the reported latencies keep theirs.
    expect(chart('Latency').queryByTestId('chart-series-TPOT')).not.toBeInTheDocument()
    expect(chart('Latency').getByTestId('chart-series-TTFT')).toBeInTheDocument()

    // Per-request decode throughput is derived from TPOT; prefill's from TTFT.
    const decode = region('Decode throughput')
    expect(within(now(decode, 'Live')).getByText('120.0')).toBeInTheDocument()
    expect(within(now(decode, 'Avg')).getByText('100.0')).toBeInTheDocument()
    expect(within(now(decode, 'Per request')).getByText('not reported')).toBeInTheDocument()
    expect(chart('Decode throughput').queryByTestId('chart-series-Per request')).not.toBeInTheDocument()
    expect(chart('Decode throughput').getByTestId('chart-series-Live')).toBeInTheDocument()
    const prefill = region('Prefill throughput')
    expect(within(now(prefill, 'Per request')).getByText('800.0')).toBeInTheDocument()
    expect(chart('Prefill throughput').getByTestId('chart-series-Per request')).toBeInTheDocument()

    const requests = region('Requests')
    expect(within(now(requests, 'Active')).getByText('3')).toBeInTheDocument()
    expect(within(now(requests, 'Queued')).getByText('1')).toBeInTheDocument()
    expect(within(now(requests, 'Total')).getByText('900')).toBeInTheDocument()
    expect(within(now(requests, 'Swapped')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(requests, 'Preempted')).getByText('not reported')).toBeInTheDocument()

    const goodput = region('SLO goodput')
    expect(within(now(goodput, 'TTFT ≤ 500 ms')).getByText('99.0')).toBeInTheDocument()
    expect(within(now(goodput, 'ITL ≤ 50 ms')).getByText('98.0')).toBeInTheDocument()
    expect(within(now(goodput, 'E2E ≤ 5 s')).getByText('97.0')).toBeInTheDocument()
    expect(within(now(goodput, 'Combined')).getByText('97.0')).toBeInTheDocument()
    expect(within(now(goodput, 'TPOT ≤ 50 ms')).getByText('not reported')).toBeInTheDocument()

    const cache = region('Cache')
    expect(within(cache).getByText('42')).toBeInTheDocument()
    expect(within(cache).getByText('55')).toBeInTheDocument()
    expect(within(cache).queryByText('not reported')).not.toBeInTheDocument()
  })

  it('says which tiles a Basalt-shaped engine does not report, and shows the rest', async () => {
    const basalt = {
      ...declaring(ALPHA, BASALT_GROUPS, {
        request_slots: 8,
        experts_total: 10_240,
        experts_on_gpu: 10_240,
        expert_gpu_cache_mib: 17_282,
        expert_host_ram_mib: 17_969,
      }),
      engine_type: 'Basalt' as const,
    }
    await showEngine(basalt, [
      ...enginePanels(),
      { id: 'experts', type: 'engine-experts', geometry: { x: 0, y: 8, w: 6, h: 4 } },
    ])

    // Its TTFT runs from the request's arrival, queue included: no queue time
    // of its own, and no inter-token latency or batch size.
    const latency = region('Latency')
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(within(now(latency, 'E2E')).getByText('4.20')).toBeInTheDocument()
    expect(within(now(latency, 'Queue')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'ITL')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'TPOT')).getByText('8')).toBeInTheDocument()
    expect(within(now(latency, 'Batch')).getByText('not reported')).toBeInTheDocument()

    const requests = region('Requests')
    expect(within(row(requests, 'Active')).getByText('of 8 slots')).toBeInTheDocument()
    expect(within(now(requests, 'Total')).getByText('900')).toBeInTheDocument()
    expect(within(now(requests, 'Preempted')).getByText('not reported')).toBeInTheDocument()

    const cache = region('Cache')
    expect(within(now(cache, 'KV cache')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(cache, 'Prefix hit')).getByText('55')).toBeInTheDocument()

    const experts = region('Experts')
    expect(within(row(experts, 'On GPU')).getByText('of 10,240')).toBeInTheDocument()
    expect(within(now(experts, 'GPU cache')).getByText('16.9')).toBeInTheDocument()
    expect(within(now(experts, 'Host RAM')).getByText('17.5')).toBeInTheDocument()
  })

  it('says how many of a Basalt engine\'s requests its latencies cover, once some are left out', async () => {
    const basalt = (total: number, timed: number) => ({
      ...declaring(ALPHA, BASALT_GROUPS, {
        total_requests: total,
        e2e_buckets: [{ le_seconds: Number.MAX_VALUE, cumulative_count: timed }],
      }),
      engine_type: 'Basalt' as const,
    })
    await showEngine(basalt(5, 5))
    expect(screen.queryByText(/\d timed/)).not.toBeInTheDocument()

    // Two raw completions: counted, and in no latency histogram.
    receive(makeSnapshot(2000, [basalt(7, 5)]))
    for (const panel of ['Latency', 'SLO goodput']) {
      expect(within(region(panel)).getByText(/^5 of 7 timed, /)).toBeInTheDocument()
    }
  })

  it('says which tiles a TensorRT-LLM 1.3 engine does not report, and shows the rest', async () => {
    const trtllm = {
      ...declaring(ALPHA, TENSORRT_LLM_1_3_GROUPS, { request_slots: 8 }),
      engine_type: 'TensorRtLlm' as const,
    }
    await showEngine(trtllm)

    const latency = region('Latency')
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(within(now(latency, 'E2E')).getByText('4.20')).toBeInTheDocument()
    expect(within(now(latency, 'Queue')).getByText('12')).toBeInTheDocument()
    expect(within(now(latency, 'ITL')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'TPOT')).getByText('8')).toBeInTheDocument()
    expect(within(now(latency, 'Batch')).getByText('not reported')).toBeInTheDocument()

    // 1.3 refreshes its iteration gauges only as a request finishes: no
    // requests in flight, queued or KV cache, and no slots without them.
    const requests = region('Requests')
    expect(within(now(requests, 'Active')).getByText('not reported')).toBeInTheDocument()
    expect(within(row(requests, 'Active')).queryByText(/slots/)).not.toBeInTheDocument()
    expect(within(now(requests, 'Queued')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(requests, 'Total')).getByText('900')).toBeInTheDocument()
    expect(within(now(requests, 'Preempted')).getByText('not reported')).toBeInTheDocument()

    const cache = region('Cache')
    expect(within(now(cache, 'KV cache')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(cache, 'Prefix hit')).getByText('55')).toBeInTheDocument()
  })

  it('shows a TensorRT-LLM 1.4 engine its requests in flight against its slots, and its KV cache', async () => {
    const trtllm = {
      ...declaring(ALPHA, TENSORRT_LLM_GROUPS, { request_slots: 8 }),
      engine_type: 'TensorRtLlm' as const,
    }
    await showEngine(trtllm)

    const requests = region('Requests')
    expect(within(row(requests, 'Active')).getByText('of 8 slots')).toBeInTheDocument()
    expect(within(now(requests, 'Queued')).queryByText('not reported')).not.toBeInTheDocument()
    expect(within(now(requests, 'Preempted')).getByText('not reported')).toBeInTheDocument()

    const cache = region('Cache')
    expect(within(now(cache, 'KV cache')).queryByText('not reported')).not.toBeInTheDocument()
    expect(within(now(cache, 'KV cache')).getByText('42')).toBeInTheDocument()
  })

  it('says which tiles a TensorFold engine does not report, and shows the rest', async () => {
    const tensorfold = {
      ...declaring(ALPHA, TENSORFOLD_GROUPS, { request_slots: 4, preemptions_total: 5 }),
      engine_type: 'TensorFold' as const,
    }
    await showEngine(tensorfold)

    // No queue time without the phase metrics; no inter-token histogram but
    // TPOT's, and no batch size.
    const latency = region('Latency')
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(within(now(latency, 'E2E')).getByText('4.20')).toBeInTheDocument()
    expect(within(now(latency, 'Queue')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'ITL')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'TPOT')).getByText('8')).toBeInTheDocument()
    expect(within(now(latency, 'Batch')).getByText('not reported')).toBeInTheDocument()

    // Its lanes are its request slots, and it counts preemptions.
    const requests = region('Requests')
    expect(within(row(requests, 'Active')).getByText('of 4 slots')).toBeInTheDocument()
    expect(within(now(requests, 'Queued')).getByText('1')).toBeInTheDocument()
    expect(within(now(requests, 'Total')).getByText('900')).toBeInTheDocument()
    expect(within(now(requests, 'Preempted')).getByText('5')).toBeInTheDocument()

    const cache = region('Cache')
    expect(within(now(cache, 'KV cache')).getByText('42')).toBeInTheDocument()
    expect(within(now(cache, 'Prefix hit')).getByText('55')).toBeInTheDocument()
  })

  it('shows a TensorFold engine started with phase metrics its queue time', async () => {
    const tensorfold = {
      ...declaring(ALPHA, TENSORFOLD_PHASE_GROUPS, { request_slots: 4 }),
      engine_type: 'TensorFold' as const,
    }
    await showEngine(tensorfold)

    const latency = region('Latency')
    expect(within(now(latency, 'Queue')).getByText('12')).toBeInTheDocument()
    expect(within(now(latency, 'ITL')).getByText('not reported')).toBeInTheDocument()
  })

  it('says which tiles a DGPP engine does not report, and shows the rest', async () => {
    const dgpp = {
      ...declaring(ALPHA, DGPP_GROUPS, { request_slots: 8 }),
      engine_type: 'Dgpp' as const,
    }
    await showEngine(dgpp)

    const latency = region('Latency')
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(within(now(latency, 'E2E')).getByText('4.20')).toBeInTheDocument()
    expect(within(now(latency, 'Queue')).getByText('12')).toBeInTheDocument()
    expect(within(now(latency, 'ITL')).getByText('9')).toBeInTheDocument()
    expect(within(now(latency, 'TPOT')).getByText('8')).toBeInTheDocument()
    expect(within(now(latency, 'Batch')).getByText('not reported')).toBeInTheDocument()

    const requests = region('Requests')
    expect(within(row(requests, 'Active')).getByText('of 8 slots')).toBeInTheDocument()
    expect(within(now(requests, 'Queued')).getByText('1')).toBeInTheDocument()
    expect(within(now(requests, 'Total')).getByText('900')).toBeInTheDocument()
    expect(within(now(requests, 'Preempted')).getByText('not reported')).toBeInTheDocument()

    const cache = region('Cache')
    expect(within(now(cache, 'KV cache')).getByText('42')).toBeInTheDocument()
    expect(within(now(cache, 'Prefix hit')).getByText('55')).toBeInTheDocument()
  })

  it('marks prefix cache not reported for DGPP launched with --no-prefix-cache', async () => {
    const dgpp = {
      ...declaring(ALPHA, DGPP_NO_PREFIX_GROUPS, { request_slots: 8 }),
      engine_type: 'Dgpp' as const,
    }
    await showEngine(dgpp)

    const cache = region('Cache')
    expect(within(now(cache, 'KV cache')).getByText('42')).toBeInTheDocument()
    expect(within(now(cache, 'Prefix hit')).getByText('not reported')).toBeInTheDocument()
  })

  // Its latency mean is a mean in every mode: plain under the "avg" the header
  // names, as every engine's mean is there, and labelled as the mean under a
  // percentile.
  it.each([
    ['avg', 'ITL'],
    ['p95', 'ITL mean'],
  ])('shows a llama.cpp-shaped engine’s ITL mean in %s, and says the rest is not reported', async (mode, itlLabel) => {
    window.localStorage.setItem('spark-dashboard:latency-mode', mode)
    await showEngine(llamaCpp(), withCharts(enginePanels()))

    const latency = region('Latency')
    expect(within(now(latency, itlLabel)).getByText('9')).toBeInTheDocument()
    const statistic = mode === 'avg' ? '' : ` ${mode}`
    const latencies = ['TTFT', 'E2E', 'TPOT'].map((name) => name + statistic)
    for (const name of [...latencies, 'Queue', 'Batch']) {
      expect(within(now(latency, name)).getByText('not reported'), name).toBeInTheDocument()
    }
    expect(chart('Latency').getByTestId(`chart-series-${itlLabel}`)).toBeInTheDocument()
    expect(chart('Latency').queryByTestId('chart-series-TTFT')).not.toBeInTheDocument()

    const requests = region('Requests')
    expect(within(now(requests, 'Active')).getByText('3')).toBeInTheDocument()
    expect(within(now(requests, 'Queued')).getByText('1')).toBeInTheDocument()
    for (const name of ['Total', 'Swapped', 'Preempted']) {
      expect(within(now(requests, name)).getByText('not reported'), name).toBeInTheDocument()
    }
    expect(chart('Requests').queryByTestId('chart-series-Total')).not.toBeInTheDocument()

    for (const [title, live] of [
      ['Prefill throughput', '3,000'],
      ['Decode throughput', '120.0'],
    ]) {
      const throughput = region(title)
      expect(within(now(throughput, 'Live')).getByText(live), title).toBeInTheDocument()
      expect(within(now(throughput, 'Avg')).queryByText('not reported'), title).toBeNull()
      expect(within(now(throughput, 'Per request')).getByText('not reported'), title).toBeInTheDocument()
    }

    expect(
      within(region('SLO goodput')).getByText(
        'llama.cpp localhost:8000 does not report latency percentiles.',
      ),
    ).toBeInTheDocument()
    expect(
      within(region('Cache')).getByText(
        'llama.cpp localhost:8000 does not report KV cache or prefix cache.',
      ),
    ).toBeInTheDocument()

    // Speculative decoding is the one group beyond throughput, requests and ITL
    // it reports: its own counters, shown as they are.
    const spec = region('Speculative decoding')
    expect(within(spec).getByText('75')).toBeInTheDocument()
    expect(within(spec).getByText('300K')).toBeInTheDocument()
    expect(within(spec).queryByText(/does not report/)).not.toBeInTheDocument()

    // No stand-in for what it has no counter for: the vLLM fixture's TTFT,
    // end-to-end latency, total and percentiles appear nowhere on the page.
    for (const stand of ['210', '4.20', '900', '400']) {
      expect(screen.queryByText(stand), stand).not.toBeInTheDocument()
    }
    expect(chart('Latency').queryByTestId('chart-series-E2E')).not.toBeInTheDocument()
  })

  it('keeps the same tiles in the same slots whichever engine the panel shows', async () => {
    // What engine rotation does to a following panel: the next snapshot shows
    // another engine. Its tiles must not come and go and reflow the panel.
    // The Requests panel is left out on purpose: vLLM's Swapped and Preempt
    // tiles stay hidden while they read zero (the vLLM specs above pin that),
    // so its tile set differs by design between engines.
    const fetchMock = serveConfiguration({ document: storedDocument(enginePanels()) })
    render(<App />)
    await configurationSettles(fetchMock)

    const tiles = (title: string) =>
      within(region(title))
        .getAllByRole('rowheader')
        .map((header) => header.textContent)
    const shown: Record<string, Array<string | null>>[] = []
    for (const [ts, engine] of [
      [1000, makeEngine(ALPHA)],
      [2000, declaring(ALPHA, SGLANG_GROUPS)],
      [3000, llamaCpp()],
    ] as const) {
      receive(makeSnapshot(ts, [engine]))
      shown.push(
        Object.fromEntries(
          ['Latency', 'Prefill throughput', 'Decode throughput'].map((title) => [title, tiles(title)]),
        ),
      )
    }

    expect(shown[0].Latency).toEqual(['TTFT', 'Queue', 'ITL', 'TPOT', 'E2E', 'Batch'])
    expect(shown[1]).toEqual(shown[0])
    expect(shown[2]).toEqual(shown[0])
  })

  it('never reads as a dash or a zero', async () => {
    // On the wire, every field of an undeclared group is null — which a tile
    // left to itself renders as the "not yet" dash.
    await showEngine(llamaCpp())

    const notReported = screen.getAllByText('not reported')
    // TTFT, E2E, Queue, TPOT, Batch; Total, Swapped, Preempt; two Per-Req.
    expect(notReported).toHaveLength(10)
    for (const text of notReported) {
      const figures = text.closest('tr')!
      expect(figures).not.toHaveTextContent('--')
      expect(within(figures).queryByText('0')).not.toBeInTheDocument()
    }
  })

  it('goes by what the engine declares, not by a value it happens to carry', async () => {
    // A snapshot declaring no TPOT or preemption group, with a TPOT figure and
    // zero counters in it all the same.
    await showEngine(
      makeEngine(ALPHA, { metric_groups: ['Throughput', 'TtftMean', 'ActiveRequests'] }),
    )

    const tpot = now(region('Latency'), 'TPOT')
    expect(within(tpot).getByText('not reported')).toBeInTheDocument()
    expect(within(tpot).queryByText('8')).not.toBeInTheDocument()
    const perRequest = now(region('Decode throughput'), 'Per request')
    expect(within(perRequest).getByText('not reported')).toBeInTheDocument()
    expect(within(perRequest).queryByText('40.0')).not.toBeInTheDocument()
    // Not hidden as a reported zero would be: the engine has no such counter.
    expect(within(now(region('Requests'), 'Preempted')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(region('Requests'), 'Swapped')).getByText('not reported')).toBeInTheDocument()
  })

  it('says in words that a figure of a reported group has no value yet', async () => {
    // "Not yet" and "not reported" side by side: the ITL percentiles are
    // reported and have no sample, TPOT is not reported at all.
    window.localStorage.setItem('spark-dashboard:latency-mode', 'p95')
    await showEngine(declaring(ALPHA, SGLANG_GROUPS, { itl_percentiles: null }))

    const latency = region('Latency')
    const itl = now(latency, 'ITL p95')
    expect(within(itl).getByText('no reading now')).toBeInTheDocument()
    expect(within(itl).queryByText('not reported')).not.toBeInTheDocument()
    expect(within(now(latency, 'TPOT p95')).getByText('not reported')).toBeInTheDocument()
  })

  it('applies the latency mode to each latency on its own', async () => {
    // Percentiles for TTFT, only a mean for ITL, nothing for E2E or TPOT.
    window.localStorage.setItem('spark-dashboard:latency-mode', 'p95')
    await showEngine(declaring(ALPHA, ['TtftPercentiles', 'TtftMean', 'ItlMean']), withCharts(enginePanels()))

    const latency = region('Latency')
    expect(within(now(latency, 'TTFT p95')).getByText('400')).toBeInTheDocument()
    expect(within(now(latency, 'ITL mean')).getByText('9')).toBeInTheDocument()
    expect(within(now(latency, 'E2E p95')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'TPOT p95')).getByText('not reported')).toBeInTheDocument()
    expect(within(latency).queryByText('TTFT mean')).not.toBeInTheDocument()
    // Each line is drawn in the statistic its tile shows, under the same label.
    expect(chart('Latency').getByTestId('chart-series-TTFT p95')).toHaveAttribute('data-values', '400')
    expect(chart('Latency').getByTestId('chart-series-ITL mean')).toHaveAttribute('data-values', '9')
    expect(chart('Latency').queryByTestId('chart-series-TPOT')).not.toBeInTheDocument()
  })

  it('decides SLO goodput for each latency on its own', async () => {
    await showEngine(declaring(ALPHA, ['TtftPercentiles', 'TtftTail']))

    const goodput = region('SLO goodput')
    expect(within(now(goodput, 'TTFT ≤ 500 ms')).getByText('99.0')).toBeInTheDocument()
    // The combined figure is the worst of the latencies that are reported.
    expect(within(now(goodput, 'Combined')).getByText('99.0')).toBeInTheDocument()
    for (const name of ['ITL ≤ 50 ms', 'E2E ≤ 5 s', 'TPOT ≤ 50 ms']) {
      expect(within(now(goodput, name)).getByText('not reported'), name).toBeInTheDocument()
    }
  })

  it('says the combined goodput is not reported when none of its latencies is', async () => {
    // Combined is the worst of TTFT, ITL and E2E; TPOT alone does not enter it,
    // so without those three it would be a dash that never fills.
    await showEngine(declaring(ALPHA, ['TpotPercentiles']))

    const goodput = region('SLO goodput')
    expect(within(now(goodput, 'TPOT ≤ 50 ms')).getByText('96.0')).toBeInTheDocument()
    const combined = now(goodput, 'Combined')
    expect(within(combined).getByText('not reported')).toBeInTheDocument()
    expect(combined).not.toHaveTextContent('--')
  })
})

/** An infernix server that has answered nothing, as it reports itself. */
const IDLE: Partial<EngineMetrics> = {
  ...Object.fromEntries(Object.keys(engineMetrics()).map((key) => [key, null])),
  active_requests: 0,
  queued_requests: 0,
  kv_cache_percent: 0.9,
  total_requests: 0,
  total_prompt_tokens: 0,
  total_generation_tokens: 0,
  prefix_cache_queries_total: 0,
  warming_up: true,
}

describe('an engine that has counted nothing yet', () => {
  const WAITING = [
    'engine-prefill-throughput',
    'engine-decode-throughput',
    'engine-latency',
    'engine-slo-goodput',
  ] as const
  const FORMS = ['figure', 'gauge', 'level', 'line', 'area', 'columns', 'table'] as const

  const AFTER_WARMUP = 'The dashboard leaves out warmup requests. Figures appear after them.'
  const AFTER_NEXT = 'Figures appear with the next request.'

  /** Every panel that waits for a request, in one chart type. */
  async function showWaiting(form: string, ...engines: Partial<EngineMetrics>[]) {
    const fetchMock = serveConfiguration({
      document: storedDocument(
        WAITING.map((type, i) => ({
          id: type,
          type,
          form,
          geometry: { x: i * 3, y: 0, w: 3, h: 4 },
        })),
        engines.length > 1 ? { source: { kind: 'all' } } : {},
      ),
    })
    visit('/pages/engines')
    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(
        1000,
        engines.map((overrides, i) => declaring([ALPHA, BETA][i], INFERNIX_GROUPS, overrides)),
      ),
    )
  }

  it.each(FORMS)('says so in a sentence, and draws nothing, as %s', async (form) => {
    await showWaiting(form, IDLE)
    for (const type of WAITING) {
      const panel = within(region(defaultPanelTitle(type)))
      expect(panel.getByText('No reading yet'), type).toBeInTheDocument()
      expect(panel.getByText(AFTER_WARMUP), type).toBeInTheDocument()
      expect(panel.queryByTestId('chart'), type).not.toBeInTheDocument()
      expect(panel.queryByRole('img'), type).not.toBeInTheDocument()
      expect(panel.queryByText('0'), type).not.toBeInTheDocument()
    }
  })

  it.each([
    // The request that ended the warmup is not counted: no total says it was there.
    ['one engine past its warmup', [{ ...IDLE, warming_up: false }], AFTER_NEXT],
    ['all engines past it', [{ ...IDLE, warming_up: false }, { ...IDLE, warming_up: false }], AFTER_NEXT],
    ['all engines, one still in it', [{ ...IDLE, warming_up: false }, IDLE], AFTER_WARMUP],
  ])('never says that there were no requests, and what brings figures: %s', async (_, engines, what) => {
    await showWaiting('line', ...engines)
    for (const type of WAITING) {
      const panel = within(region(defaultPanelTitle(type)))
      expect(panel.getByText('No reading yet'), type).toBeInTheDocument()
      expect(panel.getByText(what), type).toBeInTheDocument()
    }
  })

  it('says "now" of an engine that answered one before', async () => {
    await showWaiting('table', { ...IDLE, warming_up: false, total_generation_tokens: 312 })
    const latency = within(region('Latency'))
    expect(latency.getByText('No reading now')).toBeInTheDocument()
    expect(latency.getByText(AFTER_NEXT)).toBeInTheDocument()
    // What it has counted stays.
    const generated = within(region('Decode throughput')).getByText('Generated')
    expect(generated.nextSibling).toHaveTextContent('312')
  })

  it('keeps what an engine counted for its model before it restarted', async () => {
    await showWaiting('table', { tokens_per_sec: null, prompt_tokens_per_sec: null })
    const decode = region('Decode throughput')
    expect(within(now(decode, 'Live')).getByText('no reading now')).toBeInTheDocument()
    expect(within(now(decode, 'Avg')).getByText('100.0')).toBeInTheDocument()
  })
})

// A page configured for all models combines each figure from the engines that
// report its group (#130): one that does not report it, or whose metrics are
// off, is left out rather than entering as a zero — and the panel says how many
// engines its figures cover whenever that is not all of them.
describe('all models on engines that report different groups', () => {
  const decodePanel = {
    id: 'decode',
    type: 'engine-decode-throughput',
    geometry: { x: 0, y: 0, w: 6, h: 4 },
  }

  /** Every group but the one named — what an engine without it declares. */
  const allGroupsBut = (group: MetricGroup) => METRIC_GROUPS.filter((g) => g !== group)

  async function showAllModels(panels: readonly StoredPanel[], engines: EngineSnapshot[]) {
    const fetchMock = serveConfiguration({
      document: storedDocument(panels, { source: { kind: 'all' } }),
    })
    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, engines))
  }

  it('leaves out an engine that does not report throughput, and says how many it covers', async () => {
    await showAllModels(
      [decodePanel],
      [
        makeEngine(ALPHA),
        // Its throughput figure would be read as a sample; it is not reported.
        makeEngine(BETA, { metric_groups: ['ActiveRequests'] }, { tokens_per_sec: 640 }),
      ],
    )

    const decode = region('Decode throughput')
    expect(within(decode).getByText('120.0')).toBeInTheDocument()
    expect(within(decode).queryByText('760.0')).not.toBeInTheDocument()
    // Still the aggregate's own name, and still every engine serving, with how
    // many of them the figures actually cover beside it.
    expect(
      within(decode).getByText('All models, 2 of 2 serving, 1 of 2 reporting'),
    ).toBeInTheDocument()
    expect(
      within(decode).getByTitle('All models. 2 of 2 serving. 1 of 2 reporting'),
    ).toBeInTheDocument()
  })

  it('leaves out an engine whose metrics are off', async () => {
    await showAllModels(
      [decodePanel],
      [makeEngine(ALPHA), makeEngine(BETA, { metrics_off: '--enable-metrics', metrics: null })],
    )

    const decode = region('Decode throughput')
    expect(within(decode).getByText('120.0')).toBeInTheDocument()
    expect(within(decode).getByText('All models, 2 of 2 serving, 1 of 2 reporting')).toBeInTheDocument()
  })

  it('leaves out an engine whose metrics endpoint refuses the key', async () => {
    await showAllModels(
      [decodePanel],
      [makeEngine(ALPHA), makeEngine(BETA, { metrics_error: 'AuthRequired', metrics: null })],
    )

    const decode = region('Decode throughput')
    expect(within(decode).getByText('120.0')).toBeInTheDocument()
    expect(within(decode).getByText('All models, 2 of 2 serving, 1 of 2 reporting')).toBeInTheDocument()
  })

  it('reads exactly as before when every engine reports every group', async () => {
    await showAllModels(enginePanels(), [
      makeEngine(ALPHA, { metric_groups: [...METRIC_GROUPS] }),
      makeEngine(BETA, { metric_groups: [...METRIC_GROUPS] }, { tokens_per_sec: 640 }),
    ])

    const decode = region('Decode throughput')
    expect(within(decode).getByText('760.0')).toBeInTheDocument()
    expect(within(decode).getByText('All models, 2 of 2 serving')).toBeInTheDocument()
    expect(within(decode).getByTitle('All models. 2 of 2 serving')).toBeInTheDocument()
    // No panel on the page counts its engines when it covers all of them.
    expect(screen.queryByText(/of \d+ reporting/)).not.toBeInTheDocument()
    expect(screen.queryByText(/No running engine reports/)).not.toBeInTheDocument()
    expect(
      within(region('Speculative decoding')).getByText('No model is using speculative decoding.'),
    ).toBeInTheDocument()
  })

  it('says a group no running engine reports is not reported, rather than showing a zero', async () => {
    /** What each engine metric panel says when no running engine reports its groups. */
    const NOT_REPORTED_BY_ANY: Partial<Record<PanelType, string>> = {
      'engine-prefill-throughput': 'No running engine reports throughput or TTFT mean.',
      'engine-decode-throughput': 'No running engine reports throughput or TPOT mean.',
      'engine-latency':
        'No running engine reports latency means, latency percentiles or queue time.',
      'engine-slo-goodput': 'No running engine reports latency percentiles.',
      'engine-requests': 'No running engine reports requests or preemptions.',
      'engine-cache': 'No running engine reports KV cache or prefix cache.',
      'engine-spec-decode': 'No running engine reports speculative decoding.',
    }
    const panels = enginePanels() as Array<StoredPanel & { type: PanelType }>
    // Every engine metric panel type, so one added later is held to this too.
    expect(panels.map((p) => p.type).sort()).toEqual(Object.keys(NOT_REPORTED_BY_ANY).sort())

    await showAllModels(panels, [
      makeEngine(ALPHA, { metric_groups: [] }),
      makeEngine(BETA, { metric_groups: [] }),
    ])

    for (const { type } of panels) {
      const panel = region(defaultPanelTitle(type))
      expect(within(panel).getByText(NOT_REPORTED_BY_ANY[type]!), type).toBeInTheDocument()
      expect(within(panel).queryByText('0'), type).not.toBeInTheDocument()
      expect(within(panel).queryByText('--'), type).not.toBeInTheDocument()
      expect(within(panel).queryByTestId('chart'), type).not.toBeInTheDocument()
    }
  })

  it('says no running engine reports SLO goodput when one reports TTFT’s p50 and p95 without a histogram', async () => {
    await showAllModels(
      [{ id: 'goodput', type: 'engine-slo-goodput', geometry: { x: 0, y: 0, w: 6, h: 4 } }],
      [declaring(ALPHA, ['RequestTotal', 'TtftPercentiles']), makeEngine(BETA, { metric_groups: [] })],
    )

    expect(
      within(region('SLO goodput')).getByText('No running engine reports SLO goodput.'),
    ).toBeInTheDocument()
  })

  it('combines each half of the cache panel from the engines that report it', async () => {
    await showAllModels(
      [{ id: 'cache', type: 'engine-cache', geometry: { x: 0, y: 0, w: 6, h: 4 } }],
      [
        makeEngine(ALPHA, { metric_groups: ['KvCache'] }, { prefix_cache_hit_rate: 15 }),
        makeEngine(BETA, { metric_groups: ['PrefixCache'] }, { kv_cache_percent: 90 }),
      ],
    )

    const cache = region('Cache')
    // KV from Alpha alone (not the mean with Beta's 90, 66)…
    expect(within(cache).getByText('42')).toBeInTheDocument()
    expect(within(cache).queryByText('66')).not.toBeInTheDocument()
    // …and the prefix cache from Beta alone (not the mean with Alpha's 15, 35,
    // nor both engines' queries summed, 4M).
    expect(within(cache).getByText('55')).toBeInTheDocument()
    expect(within(cache).getByText('2M')).toBeInTheDocument()
    expect(within(cache).queryByText('35')).not.toBeInTheDocument()
    expect(within(cache).queryByText('4M')).not.toBeInTheDocument()
    // Each figure covers one engine of two, so the count is said once.
    expect(within(cache).getByText(/, 1 of 2 reporting$/)).toBeInTheDocument()
  })

  it('weights latency only by the engines that report requests', async () => {
    await showAllModels(
      [{ id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } }],
      [
        makeEngine(ALPHA),
        // Means without a request total carry no weight, so they cannot enter.
        makeEngine(BETA, { metric_groups: ['TtftMean'] }, { ttft_ms: 99_999 }),
      ],
    )

    const latency = region('Latency')
    expect(within(latency).getByText('210')).toBeInTheDocument()
    expect(within(latency).getByText(/, 1 of 2 reporting$/)).toBeInTheDocument()
  })

  it('combines TPOT from the engines that report it, and says how many that is', async () => {
    await showAllModels(
      [{ id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } }],
      [makeEngine(ALPHA), declaring(BETA, SGLANG_GROUPS)],
    )

    const latency = region('Latency')
    // vLLM's TPOT alone: the SGLang-shaped engine has none to enter.
    expect(within(now(latency, 'TPOT')).getByText('8')).toBeInTheDocument()
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(within(latency).getByText(/TPOT mean 1 of 2/)).toBeInTheDocument()
    expect(within(latency).queryByText('not reported')).not.toBeInTheDocument()
  })

  // llama.cpp counts no requests, but the inter-token latency is weighted by the
  // tokens each engine generated, which it does count (#151).
  it('counts a llama.cpp engine in the combined inter-token latency, and says which groups cover which engines', async () => {
    await showAllModels(
      [{ id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } }],
      [
        makeEngine(ALPHA),
        {
          ...declaring(BETA, LLAMA_CPP_GROUPS, {
            inter_token_latency_ms: 29,
            total_generation_tokens: 1_500_000,
          }),
          engine_type: 'LlamaCpp',
        },
      ],
    )

    const latency = region('Latency')
    // (9·500 000 + 29·1 500 000) / 2 000 000 — not vLLM's 9 alone.
    expect(within(now(latency, 'ITL')).getByText('24')).toBeInTheDocument()
    // TTFT is request-weighted, and llama.cpp has no requests to weigh in with.
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(within(latency).getByText(/ITL mean 2 of 2/)).toBeInTheDocument()
    expect(within(latency).getByText(/TTFT mean 1 of 2/)).toBeInTheDocument()
    expect(within(latency).queryByText(/, 1 of 2 reporting$/)).not.toBeInTheDocument()
  })

  // TTFT's tail is counted as its percentiles wherever it covers the same
  // engines, so a host with no engine reporting TTFT's p50 and p95 alone reads
  // exactly as it did before the tail was a group of its own.
  it.each([
    [
      'llama.cpp',
      { ...declaring(BETA, LLAMA_CPP_GROUPS), engine_type: 'LlamaCpp' as const },
      'TTFT mean 1 of 2, TTFT percentiles 1 of 2, E2E mean 1 of 2, E2E percentiles 1 of 2, ' +
        'ITL mean 2 of 2, ITL percentiles 1 of 2, TPOT mean 1 of 2, TPOT percentiles 1 of 2, ' +
        'queue time 1 of 2 reporting',
      '1 of 2 reporting',
    ],
    [
      'SGLang',
      { ...declaring(BETA, SGLANG_GROUPS), engine_type: 'Sglang' as const },
      'TTFT mean 2 of 2, TTFT percentiles 2 of 2, E2E mean 2 of 2, E2E percentiles 2 of 2, ' +
        'ITL mean 2 of 2, ITL percentiles 2 of 2, TPOT mean 1 of 2, TPOT percentiles 1 of 2, ' +
        'queue time 2 of 2 reporting',
      'TTFT percentiles 2 of 2, E2E percentiles 2 of 2, ITL percentiles 2 of 2, ' +
        'TPOT percentiles 1 of 2 reporting',
    ],
    [
      'infernix',
      { ...declaring(BETA, INFERNIX_GROUPS), engine_type: 'Infernix' as const },
      'TTFT mean 2 of 2, TTFT percentiles 2 of 2, E2E mean 2 of 2, E2E percentiles 2 of 2, ' +
        'ITL mean 1 of 2, ITL percentiles 1 of 2, TPOT mean 2 of 2, TPOT percentiles 1 of 2, ' +
        'queue time 2 of 2 reporting',
      'TTFT percentiles 2 of 2, E2E percentiles 2 of 2, ITL percentiles 1 of 2, ' +
        'TPOT percentiles 1 of 2 reporting',
    ],
  ])('captions vLLM beside %s as it did before TTFT’s tail was a group', async (_, other, latency, goodput) => {
    await showAllModels(
      [
        { id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } },
        { id: 'goodput', type: 'engine-slo-goodput', geometry: { x: 0, y: 4, w: 6, h: 4 } },
      ],
      [makeEngine(ALPHA), other],
    )

    expect(
      within(region('Latency')).getByTitle(`All models. 2 of 2 serving. ${latency}`),
    ).toBeInTheDocument()
    expect(
      within(region('SLO goodput')).getByTitle(`All models. 2 of 2 serving. ${goodput}`, {
        // After the target it misses.
        exact: false,
      }),
    ).toBeInTheDocument()
  })

  it('captions a Hibana engine beside vLLM with TTFT’s tail apart from its p50 and p95', async () => {
    await showAllModels(
      [
        { id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } },
        { id: 'goodput', type: 'engine-slo-goodput', geometry: { x: 0, y: 4, w: 6, h: 4 } },
      ],
      [makeEngine(ALPHA), { ...declaring(BETA, HIBANA_GROUPS), engine_type: 'Hibana' }],
    )

    // Both engines' TTFT p50 and p95 combine; the mean and the tail are vLLM's.
    expect(
      within(region('Latency')).getByTitle(
        'All models. 2 of 2 serving. TTFT mean 1 of 2, TTFT percentiles 2 of 2, ' +
          'TTFT tail 1 of 2, E2E mean 1 of 2, E2E percentiles 1 of 2, ITL mean 1 of 2, ' +
          'ITL percentiles 1 of 2, TPOT mean 1 of 2, TPOT percentiles 1 of 2, ' +
          'queue time 1 of 2 reporting',
      ),
    ).toBeInTheDocument()
    // Every goodput figure is vLLM's alone.
    expect(
      within(region('SLO goodput')).getByTitle('All models. 2 of 2 serving. 1 of 2 reporting', {
        exact: false,
      }),
    ).toBeInTheDocument()
  })

  it('reads the active requests of a vLLM and a Basalt together, against no slots', async () => {
    await showAllModels(
      [{ id: 'requests', type: 'engine-requests', geometry: { x: 0, y: 0, w: 6, h: 4 } }],
      [
        makeEngine(
          ALPHA,
          { metric_groups: allGroupsBut('RequestSlots').filter((g) => g !== 'ExpertPlacement') },
          { active_requests: 13 },
        ),
        {
          ...declaring(BETA, BASALT_GROUPS, { active_requests: 8, request_slots: 8 }),
          engine_type: 'Basalt',
        },
      ],
    )

    // vLLM's 13 requests do not run in Basalt's 8 slots: never "21 of 8 slots".
    const requests = region('Requests')
    expect(within(now(requests, 'Active')).getByText('21')).toBeInTheDocument()
    expect(within(row(requests, 'Active')).queryByText(/slots/)).not.toBeInTheDocument()
  })

  it('combines the inter-token latency of a llama.cpp engine alone', async () => {
    await showAllModels(
      [{ id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } }],
      [llamaCpp()],
    )

    const latency = region('Latency')
    expect(within(now(latency, 'ITL')).getByText('9')).toBeInTheDocument()
    expect(within(now(latency, 'TTFT')).getByText('not reported')).toBeInTheDocument()
    // Its one engine is every engine the figure could cover.
    expect(within(latency).queryByText(/of 1 reporting/)).not.toBeInTheDocument()
  })

  it('says a tile no running engine reports is not reported', async () => {
    await showAllModels(withCharts(enginePanels()), [
      declaring(ALPHA, SGLANG_GROUPS),
      declaring(BETA, SGLANG_GROUPS),
    ])

    const latency = region('Latency')
    expect(within(now(latency, 'TPOT')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'Batch')).getByText('not reported')).toBeInTheDocument()
    expect(within(now(latency, 'TTFT')).getByText('210')).toBeInTheDocument()
    expect(chart('Latency').queryByTestId('chart-series-TPOT')).not.toBeInTheDocument()
    expect(
      within(now(region('Decode throughput'), 'Per request')).getByText('not reported'),
    ).toBeInTheDocument()
    expect(within(now(region('Requests'), 'Preempted')).getByText('not reported')).toBeInTheDocument()
    // Every figure shown covers both engines, so no count is said.
    expect(screen.queryByText(/of 2 reporting/)).not.toBeInTheDocument()
  })

  it('says speculative decoding is not reported rather than not in use', async () => {
    await showAllModels(
      [{ id: 'spec', type: 'engine-spec-decode', geometry: { x: 0, y: 0, w: 6, h: 4 } }],
      [
        makeEngine(ALPHA, { metric_groups: allGroupsBut('SpeculativeDecoding') }),
        makeEngine(BETA, { metric_groups: allGroupsBut('SpeculativeDecoding') }),
      ],
    )

    const spec = region('Speculative decoding')
    expect(
      within(spec).getByText('No running engine reports speculative decoding.'),
    ).toBeInTheDocument()
    expect(
      within(spec).queryByText('No model is using speculative decoding.'),
    ).not.toBeInTheDocument()
  })
})

// The engine type the palette offered and no build rendered (#110), through the
// same seam as the seven above.
describe('the inference-request timeline', () => {
  /** Four finished requests, including a cold start that a mean would hide
   *  behind — the outlier is the point of showing them individually. */
  const REQUESTS: InferenceRequestData[] = [
    { start_ms: 590_000, end_ms: 600_000, tokens_per_sec: 100, ttft_ms: 200 },
    { start_ms: 595_000, end_ms: 599_000, tokens_per_sec: 120, ttft_ms: 300 },
    { start_ms: 400_000, end_ms: 410_000, tokens_per_sec: 1, ttft_ms: 2400 },
    { start_ms: 560_000, end_ms: 570_000, tokens_per_sec: 140, ttft_ms: 400 },
  ]

  /** The timeline's own rows inside one panel, in the order they are drawn. */
  function requestRows(panelName: string): HTMLElement[] {
    const list = within(region(panelName)).getByRole('group', { name: 'Inference requests' })
    return within(list).getAllByRole('row').slice(1)
  }

  function timelinePanel(extra: Record<string, unknown> = {}): StoredPanel {
    return { id: 'timeline', type: 'inference-timeline', geometry: { x: 0, y: 0, w: 6, h: 4 }, ...extra }
  }

  it('draws every request in the window, and summarizes them by median', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([timelinePanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(600_000, [makeEngine(ALPHA, { recent_requests: REQUESTS })]))

    const timeline = region('Inference requests')
    expect(within(timeline).getByText('Requests')).toBeInTheDocument()
    expect(within(timeline).getByText('4')).toBeInTheDocument()
    // Medians, not means: the cold start at 1 tok/s would drag a mean to 90.
    expect(within(timeline).getByText('110.0')).toBeInTheDocument()
    expect(within(timeline).getByText('350 ms')).toBeInTheDocument()

    // One row per request, newest first — the only place in the dashboard the
    // requests themselves are visible rather than an aggregate over them.
    const rows = requestRows('Inference requests')
    expect(rows).toHaveLength(4)
    expect(rows.map((row) => row.textContent)).toEqual([
      '100.0200 ms10.00 s0s',
      '120.0300 ms4.00 s1s',
      '140.0400 ms10.00 s30s',
      '1.02.40 s10.00 s3m',
    ])

    expect(screen.queryByText('This panel is not available yet.')).not.toBeInTheDocument()
  })

  it('shows a pinned engine only its own requests', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        timelinePanel({ id: 'alpha', title: 'Alpha timeline' }),
        {
          id: 'beta',
          type: 'inference-timeline',
          title: 'Beta timeline',
          binding: { kind: 'engine', endpoint: BETA },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(600_000, [
        makeEngine(ALPHA, { recent_requests: REQUESTS }),
        makeEngine(BETA, {
          recent_requests: [
            { start_ms: 599_000, end_ms: 600_000, tokens_per_sec: 7, ttft_ms: 50 },
          ],
        }),
      ]),
    )

    // Never the other engine's requests under this engine's name.
    expect(within(region('Alpha timeline')).getByText('4')).toBeInTheDocument()
    expect(within(region('Beta timeline')).getByText('1')).toBeInTheDocument()
    expect(requestRows('Beta timeline')).toHaveLength(1)
    expect(within(requestRows('Beta timeline')[0]).getByText('7.0')).toBeInTheDocument()
    expect(within(region('Alpha timeline')).queryByText('7.0')).not.toBeInTheDocument()
  })

  it('says the window was quiet rather than drawing an empty axis', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([timelinePanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(600_000, [makeEngine(ALPHA)]))

    const timeline = region('Inference requests')
    expect(within(timeline).getByText('No requests listed')).toBeInTheDocument()
    expect(
      within(timeline).getByText('No request was reported on its own in the last 5 minutes.'),
    ).toBeInTheDocument()
  })

  it('keeps the slot of a panel pinned to an engine that is gone, naming it', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        timelinePanel({ binding: { kind: 'engine', endpoint: 'http://localhost:9999' } }),
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(600_000, [makeEngine(ALPHA, { recent_requests: REQUESTS })]))

    // Named, never silently substituted — another engine's requests under this
    // panel's title would be worse than no requests at all.
    expect(
      within(region('Inference requests')).getByText(
        'No engine at http://localhost:9999. Pick another source in the panel settings.',
      ),
    ).toBeInTheDocument()
  })
})

describe('an engine running with its metrics endpoint off', () => {
  it('names the launch flag instead of calling the engine silent, and still shows what the engine is', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } },
        { id: 'who', type: 'engine-status', geometry: { x: 6, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {
          engine_type: 'Sglang',
          metrics: null,
          metrics_off: '--enable-metrics',
        }),
      ]),
    )

    // The distinct wire state: not "does not report" (the engine could — it
    // was launched without the flag), not "not yet" (no traffic fixes it).
    expect(
      within(region('Latency')).getByText(
        'SGLang localhost:8000 is running with metrics off — relaunch it with --enable-metrics.',
      ),
    ).toBeInTheDocument()

    // Identity and liveness are not metrics: the status panel says exactly
    // what is running, and on which port, while the metric panels wait.
    expect(within(region('Engine')).getByText('SGLang')).toBeInTheDocument()
    expect(within(region('Engine')).getByText('Qwen3-8B')).toBeInTheDocument()
  })

  it('leaves an engine without the wire field untouched — absent means metrics are on', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    const engine = makeEngine(ALPHA, { engine_type: 'Sglang' })
    expect(engine.metrics_off).toBeUndefined()
    receive(makeSnapshot(1000, [engine]))

    expect(within(region('Latency')).queryByText(/metrics off/)).not.toBeInTheDocument()
  })
})

// The engine publishes metrics, and its endpoint refused the dashboard for want
// of the engine's API key (llama-server started with --api-key, #131). Reported
// the way a refused /v1/models is — a key to configure — never as metrics off,
// which would send the operator relaunching an engine that needs no new flag.
describe('an engine whose metrics endpoint refuses the dashboard’s API key', () => {
  const METRICS_REFUSED =
    'SGLang localhost:8000 requires authentication — configure the provider API key to read its metrics.'

  function refused(overrides: Partial<EngineSnapshot> = {}): EngineSnapshot {
    return makeEngine(ALPHA, {
      engine_type: 'Sglang',
      metrics: null,
      metrics_error: 'AuthRequired',
      ...overrides,
    })
  }

  it('says every metric panel needs the key, not that metrics are off', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(metricPanels) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [refused()]))

    expect(metricPanels.length).toBeGreaterThan(0)
    for (const { type } of metricPanels) {
      const panel = region(defaultPanelTitle(type))
      expect(within(panel).getByText(METRICS_REFUSED), type).toBeInTheDocument()
      // Not a launch flag, not a moment that passes, not a property of the engine.
      expect(within(panel).queryByText(/metrics off/), type).not.toBeInTheDocument()
      expect(within(panel).queryByText(/has no metrics yet/), type).not.toBeInTheDocument()
      expect(within(panel).queryByText(/does not report/), type).not.toBeInTheDocument()
      expect(within(panel).queryByText('--'), type).not.toBeInTheDocument()
      expect(within(panel).queryByTestId('chart'), type).not.toBeInTheDocument()
    }
  })

  it('says it beside the model-name warning when /v1/models refuses the key too', async () => {
    // A llama-server with an API key refuses everything but /health, so both
    // warnings arrive together: the Engine panel says what it says about the
    // model name, and the metric panels say the same about their metrics.
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } },
        { id: 'who', type: 'engine-status', geometry: { x: 6, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [refused({ model_metadata_error: 'AuthRequired' })]))

    expect(within(region('Latency')).getByText(METRICS_REFUSED)).toBeInTheDocument()
    const status = region('Engine')
    expect(
      within(status).getByText(
        'Engine requires authentication — configure the provider API key to read the model name.',
      ),
    ).toBeInTheDocument()
    // Identity and liveness are not metrics: the Engine panel still says what
    // is running, and does not repeat the metric panels' notice.
    expect(within(status).getByText('SGLang')).toBeInTheDocument()
    expect(within(status).getByText('Serving')).toBeInTheDocument()
    expect(within(status).queryByText(METRICS_REFUSED)).not.toBeInTheDocument()
  })

  it('shows the metrics once the key is configured', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'decode', type: 'engine-decode-throughput', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [refused()]))
    expect(within(region('Decode throughput')).getByText(METRICS_REFUSED)).toBeInTheDocument()

    receive(makeSnapshot(3000, [makeEngine(ALPHA, { engine_type: 'Sglang', metrics_error: null })]))
    const decode = region('Decode throughput')
    expect(within(decode).queryByText(METRICS_REFUSED)).not.toBeInTheDocument()
    expect(within(decode).getByText('120.0')).toBeInTheDocument()
  })

  it('leaves an engine without the wire field untouched — absent means nothing refused', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'latency', type: 'engine-latency', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    const engine = makeEngine(ALPHA, { engine_type: 'Sglang' })
    expect(engine.metrics_error).toBeUndefined()
    receive(makeSnapshot(1000, [engine]))

    expect(
      within(region('Latency')).queryByText(/requires authentication/),
    ).not.toBeInTheDocument()
  })
})

describe('a mixture of experts and its request slots', () => {
  beforeEach(() => gridSubstitute.reset())

  /** A Basalt serving a mixture of experts: 8,192 of its 10,240 experts in
   *  the GPU cache, and two of its eight request slots in use. */
  const EXPERTS: Partial<EngineMetrics> = {
    experts_total: 10_240,
    experts_on_gpu: 8_192,
    expert_gpu_cache_mib: 17_282,
    expert_host_ram_mib: 17_969,
    request_slots: 8,
    active_requests: 2,
  }

  async function show(snapshot: MetricsSnapshot) {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'experts', type: 'engine-experts', geometry: { x: 0, y: 0, w: 6, h: 4 } },
        { id: 'requests', type: 'engine-requests', geometry: { x: 6, y: 0, w: 6, h: 4 } },
      ]),
    })
    render(<App />)
    await configurationSettles(fetchMock)
    receive(snapshot)
  }

  it('shows the GPU cache and the host-RAM copy apart, and says why on unified memory', async () => {
    await show(makeSnapshot(1000, [makeEngine(ALPHA, {}, EXPERTS)]))

    const experts = region('Experts')
    expect(within(now(experts, 'On GPU')).getByText('8,192')).toBeInTheDocument()
    expect(within(row(experts, 'On GPU')).getByText('of 10,240')).toBeInTheDocument()
    expect(within(now(experts, 'GPU cache')).getByText('16.9')).toBeInTheDocument()
    expect(within(now(experts, 'Host RAM')).getByText('17.5')).toBeInTheDocument()
    expect(within(experts).getByText(UNIFIED_NOTE)).toBeInTheDocument()
    // Never the two added up.
    expect(within(experts).queryByText('34.4')).not.toBeInTheDocument()
  })

  it('leaves the unified-memory note out where the GPU has memory of its own', async () => {
    const snapshot = makeSnapshot(1000, [makeEngine(ALPHA, {}, EXPERTS)])
    await show({ ...snapshot, memory: { ...snapshot.memory, is_unified: false } })

    expect(within(region('Experts')).queryByText(UNIFIED_NOTE)).not.toBeInTheDocument()
  })

  it('reads the active requests against the request slots, where the engine has them', async () => {
    await show(makeSnapshot(1000, [makeEngine(ALPHA, {}, EXPERTS)]))

    const requests = region('Requests')
    expect(within(now(requests, 'Active')).getByText('2')).toBeInTheDocument()
    expect(within(row(requests, 'Active')).getByText('of 8 slots')).toBeInTheDocument()
  })

  it('reads the active requests alone on an engine without request slots', async () => {
    await show(makeSnapshot(1000, [declaring(ALPHA, SGLANG_GROUPS, EXPERTS)]))

    const requests = region('Requests')
    expect(within(now(requests, 'Active')).getByText('2')).toBeInTheDocument()
    expect(within(row(requests, 'Active')).queryByText(/slots/)).not.toBeInTheDocument()
  })
})

describe('how busy the experts of a mixture of experts are', () => {
  beforeEach(() => gridSubstitute.reset())

  const SAMPLE: ExpertActivity = {
    total: 10_240,
    cells: 'Sampled',
    routed: [1.9, 0, 0.6, 0],
    recent: [10.3, 1, 4, 0],
  }

  function basalt(activity: ExpertActivity | null, endpoint = ALPHA): EngineSnapshot {
    return {
      ...declaring(endpoint, BASALT_GROUPS, { expert_activity: activity }),
      engine_type: 'Basalt',
    }
  }

  async function show(engines: EngineSnapshot[], page: object = {}) {
    const fetchMock = serveConfiguration({
      document: storedDocument(
        [{ id: 'map', type: 'engine-expert-activity', geometry: { x: 0, y: 0, w: 6, h: 4 } }],
        page,
      ),
    })
    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, engines))
    return region('Expert activity')
  }

  const map = (panel: HTMLElement) => within(panel).getByRole('img')

  it('says what a cell is and how often the experts shown are looked up', async () => {
    const panel = await show([basalt(SAMPLE)])

    expect(within(panel).getByText('4 of 10,240')).toBeInTheDocument()
    expect(within(panel).getByText('1 expert')).toBeInTheDocument()
    expect(within(panel).getByText('2.5/s')).toBeInTheDocument()
    expect(map(panel)).toHaveAccessibleName(/4 of 10,240 experts.*2 of 4 cells in use/)
  })

  it('says that a cell of sums has many experts, and follows the engine to idle', async () => {
    const sums: ExpertActivity = { ...SAMPLE, cells: 'Summed', routed: [900, 0, 100, 200] }
    const panel = await show([basalt(sums)])
    expect(within(panel).getByText('2560 experts')).toBeInTheDocument()
    expect(within(panel).getByText('1,200/s')).toBeInTheDocument()

    receive(makeSnapshot(1500, [basalt({ ...sums, routed: [0, 0, 0, 0] })]))
    expect(within(panel).getByText('None now')).toBeInTheDocument()
    expect(map(panel)).toHaveAccessibleName(/No lookups now/)
  })

  it('says so when the engine reports no map, as for a dense model', async () => {
    const dense = BASALT_GROUPS.filter((g) => g !== 'ExpertPlacement' && g !== 'ExpertActivity')
    const panel = await show([{ ...basalt(null), metric_groups: dense }])

    expect(within(panel).getByText('Not reported')).toBeInTheDocument()
    expect(
      within(panel).getByText('Basalt localhost:8000 does not report expert activity.'),
    ).toBeInTheDocument()
    expect(within(panel).queryByRole('img')).not.toBeInTheDocument()
  })

  it('maps no experts on a page of all models', async () => {
    const panel = await show([basalt(SAMPLE), basalt(SAMPLE, BETA)], { source: { kind: 'all' } })

    expect(within(panel).getByText('All models')).toBeInTheDocument()
    expect(within(panel).queryByRole('img')).not.toBeInTheDocument()
  })
})

describe('speculative decoding on an engine that reports gauges instead of counters', () => {
  it('shows the acceptance figures an SGLang drafter reports — no counters exist there', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'spec', type: 'engine-spec-decode', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {
          engine_type: 'Sglang',
          metrics: engineMetrics({
            spec_decode_draft_tokens_total: null,
            spec_decode_accepted_tokens_total: null,
            spec_decode_drafts_total: null,
            spec_decode_acceptance_rate: 60,
            spec_decode_mean_acceptance_length: 2.8,
          }),
        }),
      ]),
    )

    const panel = region('Speculative decoding')
    expect(within(panel).queryByText('SGLang localhost:8000 is not using speculative decoding.')).not.toBeInTheDocument()
    expect(within(panel).getByText('60')).toBeInTheDocument()
    expect(within(panel).getByText('2.80')).toBeInTheDocument()
  })

  it('keeps a zero vLLM counter reading as "not yet", never as "not configured"', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'spec', type: 'engine-spec-decode', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(
          ALPHA,
          {},
          {
            spec_decode_draft_tokens_total: 0,
            spec_decode_accepted_tokens_total: 0,
            spec_decode_drafts_total: 0,
            spec_decode_acceptance_rate: null,
            spec_decode_acceptance_rate_live: null,
            spec_decode_mean_acceptance_length: null,
          },
        ),
      ]),
    )

    expect(
      within(region('Speculative decoding')).getByText('This engine has drafted no tokens yet.'),
    ).toBeInTheDocument()
  })

  // An SGLang drafter logs its acceptance gauges as 0 until it verifies a
  // draft, exactly like a server with none; the backend tells them apart and
  // reports the configured one as zero draft rounds.
  it('says an idle SGLang drafter has drafted nothing yet, not that it runs none', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'spec', type: 'engine-spec-decode', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {
          engine_type: 'Sglang',
          metrics: engineMetrics({ spec_decode_drafts_total: 0 }),
        }),
      ]),
    )

    const panel = region('Speculative decoding')
    expect(within(panel).getByText('This engine has drafted no tokens yet.')).toBeInTheDocument()
    expect(
      within(panel).queryByText('This engine is not using speculative decoding.'),
    ).not.toBeInTheDocument()
  })

  it('says an SGLang engine without a drafter is not using speculative decoding', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'spec', type: 'engine-spec-decode', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, { engine_type: 'Sglang', metrics: engineMetrics() }),
      ]),
    )

    expect(
      within(region('Speculative decoding')).getByText(
        'This engine is not using speculative decoding.',
      ),
    ).toBeInTheDocument()
  })

  // Rounds drafted but no acceptance figure logged yet (SGLang logs its
  // gauges every few dozen decode steps): the drafter has drafted, so the
  // panel says that its figures are still to come, and not that there are none.
  it('waits for the gauges of an SGLang drafter that has drafted', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'spec', type: 'engine-spec-decode', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {
          engine_type: 'Sglang',
          metrics: engineMetrics({ spec_decode_drafts_total: 12 }),
        }),
      ]),
    )

    const panel = region('Speculative decoding')
    expect(within(panel).queryByText(/drafted no tokens yet/)).not.toBeInTheDocument()
    expect(within(panel).getByText('No reading now')).toBeInTheDocument()
  })
})

// One Ollama server is one engine holding a list of models in place of one
// (#132): it is named by that list wherever the UI names an engine by its model.
describe('an Ollama engine', () => {
  it('shows an Ollama engine under its own name and icon', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'who', type: 'engine-status', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [ollamaEngine([TINYLLAMA])]))

    const chip = within(region('Engine')).getByText('Ollama').parentElement
    expect(chip?.querySelector('img')?.getAttribute('src')).toBe('/icons/ollama.svg')
  })

  it('names it on a panel’s identity row by the models it holds, marking no one provider', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'ollama',
          type: 'inference-timeline',
          title: 'Ollama requests',
          binding: { kind: 'engine', endpoint: OLLAMA_ENDPOINT },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA), ollamaEngine([HF_QWEN, TINYLLAMA])]))

    const panel = region('Ollama requests')
    expect(
      within(panel).getByText('Qwen3-8B-GGUF:Q4_K_M +1 more, Ollama localhost:11434'),
    ).toBeInTheDocument()
    // Two providers' models on one engine: one mark would claim one for both.
    expect(within(panel).queryByRole('img')).not.toBeInTheDocument()
  })

  it('marks the identity row only for a single model with an avatar', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'ollama',
          type: 'inference-timeline',
          title: 'Ollama requests',
          binding: { kind: 'engine', endpoint: OLLAMA_ENDPOINT },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA), ollamaEngine([HF_QWEN])]))
    expect(within(region('Ollama requests')).getByRole('img', { name: 'Qwen' })).toHaveAttribute(
      'src',
      QWEN_AVATAR,
    )

    // tinyllama carries "llama" in its name and is still not Meta's.
    receive(makeSnapshot(3000, [makeEngine(ALPHA), ollamaEngine([TINYLLAMA])]))
    const panel = region('Ollama requests')
    expect(
      within(panel).getByText('tinyllama:latest, Ollama localhost:11434'),
    ).toBeInTheDocument()
    expect(within(panel).queryByRole('img')).not.toBeInTheDocument()
  })

  it('counts it once on the All engines overview, by what it holds', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        { id: 'all', type: 'engines-overview', geometry: { x: 0, y: 0, w: 6, h: 4 } },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [makeEngine(ALPHA), ollamaEngine([])]))

    const all = region('All engines')
    // Idle is running: the engine is up with nothing loaded.
    expect(within(all).getByText('2 of 2 running')).toBeInTheDocument()
    expect(within(all).getByText('Qwen3-8B')).toBeInTheDocument()
    expect(within(all).getByText('No model loaded')).toBeInTheDocument()

    receive(makeSnapshot(3000, [makeEngine(ALPHA), ollamaEngine([HF_QWEN, TINYLLAMA])]))
    expect(
      within(region('All engines')).getByText('Qwen3-8B-GGUF:Q4_K_M +1 more'),
    ).toBeInTheDocument()
  })
})

// The Engine panel lists what an Ollama engine holds now, one row per model, and
// re-renders it from every snapshot (#132).
describe('the Engine panel on an Ollama engine', () => {
  function statusPanel(extra: Record<string, unknown> = {}): StoredPanel {
    return { id: 'who', type: 'engine-status', geometry: { x: 0, y: 0, w: 6, h: 4 }, ...extra }
  }

  /** The panel's rows of loaded models, in the order they are drawn. */
  function loadedRows(panel: HTMLElement): HTMLElement[] {
    const list = within(panel).getByRole('group', { name: 'Loaded models' })
    return within(list).getAllByRole('row').slice(1)
  }

  it('lists each loaded model with what Ollama says about it', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([statusPanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [ollamaEngine([HF_QWEN, TINYLLAMA])]))

    const status = region('Engine')
    expect(within(status).getByText('Qwen3-8B-GGUF:Q4_K_M +1 more')).toBeInTheDocument()
    expect(within(status).getByText('Serving')).toBeInTheDocument()

    const [qwen, tinyllama] = loadedRows(status)
    // In the backend's name order, each with its size, quantization and memory —
    // the VRAM share only where the model is not wholly in VRAM.
    for (const fact of ['Qwen3-8B-GGUF:Q4_K_M', '8.2B', 'Q4_K_M', '6.0 GB (4.0 GB VRAM)']) {
      expect(within(qwen).getByText(fact), fact).toBeInTheDocument()
    }
    for (const fact of ['tinyllama:latest', '1B', 'Q4_0', '763.4 MB']) {
      expect(within(tinyllama).getByText(fact), fact).toBeInTheDocument()
    }

    // A row is marked when its model has an avatar; tinyllama, a library model, has none.
    expect(within(qwen).getByRole('img', { name: 'Qwen' })).toHaveAttribute(
      'src',
      QWEN_AVATAR,
    )
    expect(within(tinyllama).queryByRole('img')).not.toBeInTheDocument()
    // The engine as a whole holds two providers' models, so it wears no mark:
    // the Qwen row's is the only one in the panel.
    expect(within(status).getAllByRole('img')).toHaveLength(1)
  })

  it('names each model as published, with its id below and the engine\'s mark where it has none', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([statusPanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [ollamaEngine([{ ...HF_QWEN, official_name: 'Qwen3-8B' }, TINYLLAMA])]))

    const status = region('Engine')
    expect(within(status).getByText('Qwen3-8B +1 more')).toBeInTheDocument()
    const [qwen, tinyllama] = loadedRows(status)
    expect(within(qwen).getByText('Qwen3-8B')).toBeInTheDocument()
    expect(within(qwen).getByText(HF_QWEN.name)).toBeInTheDocument()
    // One name for both, said once.
    expect(within(tinyllama).getAllByText('tinyllama:latest')).toHaveLength(1)
    expect(tinyllama.querySelector('img')).toHaveAttribute('src', '/icons/ollama.svg')
  })

  it('is about the one model it holds, as of any engine with one', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([statusPanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [ollamaEngine([{ ...HF_QWEN, official_name: 'Qwen3-8B' }])]))

    const status = region('Engine')
    expect(within(status).queryByRole('group', { name: 'Loaded models' })).not.toBeInTheDocument()
    expect(within(status).getByText('Qwen3-8B')).toBeInTheDocument()
    expect(within(status).getByText(HF_QWEN.name).parentElement).toHaveTextContent(`Model ID ${HF_QWEN.name}`)
    expect(within(status).getByRole('img', { name: 'Qwen' })).toHaveAttribute('src', QWEN_AVATAR)
    for (const fact of ['8.2B', 'Q4_K_M', '4K', '6.0 GB (4.0 GB VRAM)', 'Direct']) {
      expect(within(status).getByText(fact), fact).toBeInTheDocument()
    }
  })

  it('reads the captured tinyllama as Ollama reported it, with no provider guessed', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([statusPanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [ollamaEngine([TINYLLAMA])]))

    const status = region('Engine')
    for (const fact of ['tinyllama:latest', '1B', 'Q4_0', '2K', '763.4 MB']) {
      expect(within(status).getByText(fact), fact).toBeInTheDocument()
    }
    expect(within(status).getByText('763.4 MB').title).toMatch(/^Unloads at \S/)
    // "llama" is in the name and Meta is not the provider: the engine's own mark
    // stands in for it.
    expect(within(status).queryByRole('img')).not.toBeInTheDocument()
    expect(within(status).queryByText('Provider')).not.toBeInTheDocument()
    expect(status.querySelector('img')).toHaveAttribute('src', '/icons/ollama.svg')
  })

  it('shows each loaded model\'s context window, and when it unloads on hover', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([statusPanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [ollamaEngine([HF_QWEN, TINYLLAMA])]))

    const [qwen, tinyllama] = loadedRows(region('Engine'))
    // The captured tinyllama: a 2048-token window, unloading at a set time.
    expect(within(tinyllama).getByText('2K')).toBeInTheDocument()
    expect(tinyllama.getAttribute('title')).toMatch(/^Unloads at \S/)
    // A model with no expiry says nothing on hover.
    expect(within(qwen).getByText('4K')).toBeInTheDocument()
    expect(qwen).not.toHaveAttribute('title')
  })

  it('omits the context window of a model that does not report one', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([statusPanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [ollamaEngine([HF_QWEN, { ...TINYLLAMA, context_length: null, expires_at: null }])]),
    )

    const [, row] = loadedRows(region('Engine'))
    expect(within(row).queryByText('2K')).not.toBeInTheDocument()
    expect(row).not.toHaveAttribute('title')
  })

  it('says an idle engine has no model loaded, and shows it running', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument([statusPanel()]) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [ollamaEngine([])]))

    const status = region('Engine')
    expect(within(status).getByText('No model loaded')).toBeInTheDocument()
    expect(within(status).getByText('Serving')).toBeInTheDocument()
    expect(within(status).queryByRole('group', { name: 'Loaded models' })).not.toBeInTheDocument()
    // Still the engine, with everything else it says about itself.
    expect(within(status).getByText('Ollama')).toBeInTheDocument()
    expect(within(status).getByText('Direct')).toBeInTheDocument()
  })

  it('follows models as they load and unload, pinned or named by the page source', async () => {
    // One Ollama server is one engine, identified by its endpoint: a panel
    // pinned to it and a page source naming it keep pointing at it while its
    // models change — beside a vLLM engine the page would otherwise default to.
    const fetchMock = serveConfiguration({
      document: JSON.stringify({
        version: DASHBOARD_SCHEMA_VERSION,
        pages: [
          {
            id: 'engines',
            name: 'Engines',
            source: { kind: 'engine', endpoint: OLLAMA_ENDPOINT },
            panels: [
              statusPanel({
                id: 'pinned',
                title: 'Pinned',
                binding: { kind: 'engine', endpoint: OLLAMA_ENDPOINT },
              }),
              statusPanel({
                id: 'following',
                title: 'Following',
                geometry: { x: 6, y: 0, w: 6, h: 4 },
              }),
            ],
          },
        ],
      }),
    })

    render(<App />)
    await configurationSettles(fetchMock)

    /** The names a panel's rows show, in order; none unless it holds several. */
    const names = (title: string) => {
      const panel = region(title)
      if (!within(panel).queryByRole('group', { name: 'Loaded models' })) return []
      return loadedRows(panel).map((row) => row.querySelector('p')!.textContent)
    }

    receive(makeSnapshot(1000, [makeEngine(ALPHA), ollamaEngine([])]))
    for (const title of ['Pinned', 'Following']) {
      expect(within(region(title)).getByText('No model loaded'), title).toBeInTheDocument()
      expect(names(title), title).toEqual([])
    }

    receive(makeSnapshot(3000, [makeEngine(ALPHA), ollamaEngine([TINYLLAMA])]))
    for (const title of ['Pinned', 'Following']) {
      expect(within(region(title)).getByText('tinyllama:latest'), title).toBeInTheDocument()
      expect(names(title), title).toEqual([])
    }

    receive(makeSnapshot(5000, [makeEngine(ALPHA), ollamaEngine([HF_QWEN, TINYLLAMA])]))
    for (const title of ['Pinned', 'Following']) {
      expect(
        within(region(title)).getByText('Qwen3-8B-GGUF:Q4_K_M +1 more'),
        title,
      ).toBeInTheDocument()
      expect(names(title), title).toEqual(['Qwen3-8B-GGUF:Q4_K_M', 'tinyllama:latest'])
    }

    receive(makeSnapshot(7000, [makeEngine(ALPHA), ollamaEngine([])]))
    for (const title of ['Pinned', 'Following']) {
      expect(within(region(title)).getByText('No model loaded'), title).toBeInTheDocument()
      expect(names(title), title).toEqual([])
      // Never repointed, and never the vLLM engine's identity in its place.
      expect(within(region(title)).queryByText(/No engine at/), title).not.toBeInTheDocument()
      expect(within(region(title)).queryByText('Qwen3-8B'), title).not.toBeInTheDocument()
    }
  })
})

// Ollama exposes no server-side metrics: it declares no metric group, so every
// metric panel bound to it says so — not "no metrics yet", not "no model", and
// not metrics off, since no launch flag would turn any on (#132).
describe('metric panels bound to an Ollama engine', () => {
  const NOT_REPORTED: Partial<Record<PanelType, string>> = {
    'engine-prefill-throughput': 'Ollama localhost:11434 does not report throughput or TTFT mean.',
    'engine-decode-throughput': 'Ollama localhost:11434 does not report throughput or TPOT mean.',
    'engine-latency':
      'Ollama localhost:11434 does not report latency means, latency percentiles or queue time.',
    'engine-slo-goodput': 'Ollama localhost:11434 does not report latency percentiles.',
    'engine-requests': 'Ollama localhost:11434 does not report requests or preemptions.',
    'engine-cache': 'Ollama localhost:11434 does not report KV cache or prefix cache.',
    'engine-spec-decode': 'Ollama localhost:11434 does not report speculative decoding.',
    'engine-experts': 'Ollama localhost:11434 does not report expert placement.',
    'engine-expert-activity': 'Ollama localhost:11434 does not report expert activity.',
  }

  const NOTHING_LOADED: LoadedModel[] = []

  it.each([
    ['nothing loaded', NOTHING_LOADED],
    ['a model loaded', [TINYLLAMA]],
  ])('says every metric panel is not reported, with %s', async (_, loaded) => {
    expect(metricPanels.map((p) => p.type).sort()).toEqual(Object.keys(NOT_REPORTED).sort())

    const fetchMock = serveConfiguration({ document: storedDocument(metricPanels) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [ollamaEngine(loaded)]))

    for (const { type } of metricPanels) {
      const panel = region(defaultPanelTitle(type))
      expect(within(panel).getByText(NOT_REPORTED[type]!), type).toBeInTheDocument()
      // Not a moment in the engine's life that passes, and not a flag to set.
      expect(within(panel).queryByText(/has no metrics yet/), type).not.toBeInTheDocument()
      expect(within(panel).queryByText(/has no model loaded/), type).not.toBeInTheDocument()
      expect(within(panel).queryByText(/metrics off/), type).not.toBeInTheDocument()
      expect(within(panel).queryByText('--'), type).not.toBeInTheDocument()
      expect(within(panel).queryByTestId('chart'), type).not.toBeInTheDocument()
    }
  })

  it('keeps saying so as its models change', async () => {
    const fetchMock = serveConfiguration({
      document: storedDocument([
        {
          id: 'decode',
          type: 'engine-decode-throughput',
          binding: { kind: 'engine', endpoint: OLLAMA_ENDPOINT },
          geometry: { x: 0, y: 0, w: 6, h: 4 },
        },
        {
          id: 'latency',
          type: 'engine-latency',
          binding: { kind: 'engine', endpoint: OLLAMA_ENDPOINT },
          geometry: { x: 6, y: 0, w: 6, h: 4 },
        },
      ]),
    })

    render(<App />)
    await configurationSettles(fetchMock)

    const states: Array<[number, LoadedModel[]]> = [
      [1000, [TINYLLAMA]],
      [3000, [HF_QWEN, TINYLLAMA]],
      [5000, []],
    ]
    for (const [ts, loaded] of states) {
      receive(makeSnapshot(ts, [makeEngine(ALPHA), ollamaEngine(loaded)]))
      expect(
        within(region('Decode throughput')).getByText(NOT_REPORTED['engine-decode-throughput']!),
      ).toBeInTheDocument()
      expect(
        within(region('Latency')).getByText(NOT_REPORTED['engine-latency']!),
      ).toBeInTheDocument()
    }
  })

  it('says no running engine reports them on a page of all models over Ollama alone', async () => {
    const fetchMock = serveConfiguration({
      document: JSON.stringify({
        version: DASHBOARD_SCHEMA_VERSION,
        pages: [
          {
            id: 'engines',
            name: 'Engines',
            source: { kind: 'all' },
            panels: [
              {
                id: 'decode',
                type: 'engine-decode-throughput',
                geometry: { x: 0, y: 0, w: 6, h: 4 },
              },
              { id: 'latency', type: 'engine-latency', geometry: { x: 6, y: 0, w: 6, h: 4 } },
            ],
          },
        ],
      }),
    })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(makeSnapshot(1000, [ollamaEngine([TINYLLAMA])]))

    expect(
      within(region('Decode throughput')).getByText(
        'No running engine reports throughput or TPOT mean.',
      ),
    ).toBeInTheDocument()
    expect(
      within(region('Latency')).getByText(
        'No running engine reports latency means, latency percentiles or queue time.',
      ),
    ).toBeInTheDocument()
  })
})

// A llama-server answers /metrics only when launched with `--metrics` (#131).
// Without it the engine is running and every metric panel names the flag, with
// the engine named the way the other panels name it.
describe('a llama.cpp engine launched without --metrics', () => {
  it('says every metric panel is running with metrics off, and names --metrics', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(metricPanels) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {
          engine_type: 'LlamaCpp',
          metric_groups: [...LLAMA_CPP_GROUPS],
          metrics: null,
          metrics_off: '--metrics',
        }),
      ]),
    )

    expect(metricPanels.length).toBeGreaterThan(0)
    for (const { type } of metricPanels) {
      const panel = region(defaultPanelTitle(type))
      expect(
        within(panel).getByText(
          'llama.cpp localhost:8000 is running with metrics off — relaunch it with --metrics.',
        ),
        type,
      ).toBeInTheDocument()
      expect(within(panel).queryByText(/does not report/), type).not.toBeInTheDocument()
    }
  })
})

// A llama-server started with no model is a router that spawns one server per
// model. It is a running engine that reports no metric group, and no flag
// would change that — so "not reported", never metrics off (#131).
describe('a llama.cpp router', () => {
  const NOT_REPORTED: Partial<Record<PanelType, string>> = {
    'engine-prefill-throughput': 'llama.cpp localhost:8000 does not report throughput or TTFT mean.',
    'engine-decode-throughput': 'llama.cpp localhost:8000 does not report throughput or TPOT mean.',
    'engine-latency':
      'llama.cpp localhost:8000 does not report latency means, latency percentiles or queue time.',
    'engine-slo-goodput': 'llama.cpp localhost:8000 does not report latency percentiles.',
    'engine-requests': 'llama.cpp localhost:8000 does not report requests or preemptions.',
    'engine-cache': 'llama.cpp localhost:8000 does not report KV cache or prefix cache.',
    'engine-spec-decode': 'llama.cpp localhost:8000 does not report speculative decoding.',
    'engine-experts': 'llama.cpp localhost:8000 does not report expert placement.',
    'engine-expert-activity': 'llama.cpp localhost:8000 does not report expert activity.',
  }

  it('says every metric panel is not reported, not that metrics are off', async () => {
    expect(metricPanels.map((p) => p.type).sort()).toEqual(Object.keys(NOT_REPORTED).sort())

    const fetchMock = serveConfiguration({ document: storedDocument(metricPanels) })

    render(<App />)
    await configurationSettles(fetchMock)
    receive(
      makeSnapshot(1000, [
        makeEngine(ALPHA, {
          engine_type: 'LlamaCpp',
          model: null,
          metric_groups: [],
          metrics: null,
        }),
      ]),
    )

    for (const { type } of metricPanels) {
      const panel = region(defaultPanelTitle(type))
      expect(within(panel).getByText(NOT_REPORTED[type]!), type).toBeInTheDocument()
      expect(within(panel).queryByText(/metrics off/), type).not.toBeInTheDocument()
      expect(within(panel).queryByText(/has no model/), type).not.toBeInTheDocument()
      expect(within(panel).queryByText('--'), type).not.toBeInTheDocument()
      expect(within(panel).queryByTestId('chart'), type).not.toBeInTheDocument()
    }
  })
})
