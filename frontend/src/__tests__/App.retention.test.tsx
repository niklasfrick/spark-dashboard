import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import {
  configurationResets,
  configurationResponse,
  serveConfiguration,
  type FetchMock,
} from '../test/configurationServer'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { READ_ONLY_HEADER } from '../lib/dashboard/client'
import { PANEL_TYPE_IDS, panelMetricGroups } from '../lib/dashboard/panels'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import { RETENTION_URL } from '../lib/retention'
import type { EngineMetrics, EngineSnapshot, MetricsSnapshot } from '../types/metrics'

substituteWebSocket()

vi.mock('@/components/charts/TrendPlot', () => import('@/test/trendPlot'))

const ALPHA = 'http://localhost:8000'
const BETA = 'http://localhost:8001'

/** Retention began at 14:03; the newest snapshot is later the same day. */
const SINCE = new Date(2026, 11, 5, 14, 3)
const NOW = new Date(2026, 11, 5, 18, 30)
/** A later snapshot's time: the store skips one stamped like the last. */
const LATER = new Date(2026, 11, 5, 18, 31)
const since = (date: Date) => date.getTime() / 1000
const clock = (date: Date) => date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const full = (date: Date) =>
  date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

function engineMetrics(): EngineMetrics {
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
  }
}

function engine(
  endpoint: string,
  model: string | null,
  overrides: Partial<EngineSnapshot> = {},
): EngineSnapshot {
  return {
    engine_type: 'Vllm',
    endpoint,
    status: { type: 'Running' },
    model:
      model === null
        ? null
        : {
            name: model,
            parameter_size: null,
            quantization: null,
            precision: null,
            tensor_type: null,
            model_type: null,
            pipeline_tag: null,
            hf_org: null,
            avatar_url: null,
          },
    metrics: engineMetrics(),
    retained_since: since(SINCE),
    recent_requests: [],
    deployment_mode: 'Native',
    ...overrides,
  }
}

function snapshot(engines: EngineSnapshot[], at: Date = NOW): MetricsSnapshot {
  return {
    timestamp_ms: at.getTime(),
    gpu: {
      index: 0,
      name: 'NVIDIA GB10',
      utilization_percent: 40,
      memory_total_bytes: null,
      memory_used_bytes: null,
      temperature_celsius: 55,
      power_watts: 180,
      power_limit_watts: 300,
      clock_graphics_mhz: 1900,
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
    disk: { name: 'nvme0n1', read_bytes_per_sec: 0, write_bytes_per_sec: 0 },
    network: { name: 'enp1s0', rx_bytes_per_sec: 0, tx_bytes_per_sec: 0 },
    engines,
    gpu_events: [],
  }
}

function storedDocument(panels: unknown[], source?: unknown): string {
  return JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [{ id: 'engines', name: 'Engines', ...(source ? { source } : {}), panels }],
  })
}

const REQUESTS = { id: 'requests', type: 'engine-requests', geometry: { x: 0, y: 0, w: 6, h: 4 } }

/** Every panel type that shows an engine's metrics, two to a row. */
const METRIC_PANELS = PANEL_TYPE_IDS.filter((type) => panelMetricGroups(type).length > 0).map(
  (type, i) => ({ id: type, type, geometry: { x: (i % 2) * 6, y: Math.floor(i / 2) * 2, w: 6, h: 2 } }),
)

function serve(document: string, answer: () => Promise<Response> = answered(204)) {
  const configuration = serveConfiguration({ document })
  const retention = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(answer)
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    url.startsWith(RETENTION_URL) ? retention(url, init) : configuration(url, init),
  )
  return { configuration, retention }
}

function answered(status: number, readOnly = false) {
  return () =>
    Promise.resolve(
      new Response(null, { status, headers: { [READ_ONLY_HEADER]: String(readOnly) } }),
    )
}

function resets(retention: FetchMock) {
  return retention.mock.calls.map(([url, init]) => {
    expect(init?.method).toBe('DELETE')
    return Object.fromEntries(new URL(url, 'http://dashboard.test').searchParams)
  })
}

async function openPage(configuration: FetchMock) {
  render(<App />)
  await waitFor(() => expect(configuration).toHaveBeenCalled())
  await act(() => configurationResponse(configuration))
}

/** Delivers one snapshot, which flushes on receipt. */
function receive(metrics: MetricsSnapshot) {
  act(() => {
    MockWebSocket.instances[0].receive(JSON.stringify(metrics))
    vi.advanceTimersByTime(2000)
  })
}

const requestsPanel = () => screen.getByRole('region', { name: 'Requests' })
const trigger = (name: string | RegExp = /^Retained since/) =>
  screen.getByRole('button', { name })
const dialog = () => screen.getByRole('dialog', { name: 'Retained figures' })
const resetButton = () => within(dialog()).getByRole('button', { name: 'Reset retained figures' })

const READ_ONLY =
  "The dashboard is read-only. The server's state directory is not writable, so the retained figures cannot be reset."
const FAILED =
  'Resetting the retained figures failed. The server did not confirm that the reset was stored. Try again.'

beforeEach(() => {
  MockWebSocket.instances = []
  vi.useFakeTimers({ shouldAdvanceTime: true })
  window.history.replaceState(null, '', '/pages/engines')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the retention control', () => {
  it('says since when the model counts, once per page, on the Requests panel', async () => {
    const { configuration } = serve(storedDocument(METRIC_PANELS))
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B')]))

    const control = within(requestsPanel()).getByRole('button', {
      name: `Retained since ${clock(SINCE)}`,
    })
    expect(control).toHaveTextContent(`Since ${clock(SINCE)}`)
    expect(control).toHaveAttribute('title', `Retained since ${full(SINCE)}`)
    expect(screen.getAllByRole('button', { name: /^Retained since/ })).toHaveLength(1)
  })

  it('appears once an engine that was starting serves, without breaking the panel', async () => {
    const { configuration } = serve(storedDocument([REQUESTS]))
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B', { status: { type: 'Loading' }, metrics: null })]))
    expect(screen.queryByRole('button', { name: /^Retained since/ })).not.toBeInTheDocument()

    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B')], LATER))

    expect(within(requestsPanel()).getByText('900')).toBeInTheDocument()
    expect(trigger()).toBeInTheDocument()
  })

  it('is not there for an engine nothing is retained for', async () => {
    const { configuration } = serve(storedDocument([REQUESTS]))
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B', { retained_since: null })]))

    expect(within(requestsPanel()).getByText('900')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Retained since/ })).not.toBeInTheDocument()
  })

  it('is not there on all models, which has no one retention to reset', async () => {
    const { configuration } = serve(storedDocument([REQUESTS], { kind: 'all' }))
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B'), engine(BETA, 'meta-llama/Llama-3-8B')]))

    expect(within(requestsPanel()).getByText('1,800')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Retained since/ })).not.toBeInTheDocument()
  })

  it('asks first, naming the model and the endpoint, and resets nothing until confirmed', async () => {
    const { configuration, retention } = serve(storedDocument([REQUESTS]))
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B')]))

    await userEvent.click(trigger())
    expect(within(dialog()).getByText(`Counting since ${full(SINCE)}`)).toBeInTheDocument()

    await userEvent.click(resetButton())
    const asking = within(dialog()).getByRole('group', { name: 'Confirm reset' })
    expect(asking).toHaveTextContent(
      'Reset the retained figures of Qwen/Qwen3-8B on localhost:8000? They restart from now, ' +
        'and the figures retained so far cannot be recovered.',
    )
    expect(retention).not.toHaveBeenCalled()

    await userEvent.click(within(asking).getByRole('button', { name: 'Cancel' }))
    expect(resetButton()).toBeInTheDocument()
    expect(retention).not.toHaveBeenCalled()
  })

  it('resets the model on the engine the panel shows, and closes', async () => {
    // Pinned to the second engine, so "the first engine" would be the wrong one.
    const { configuration, retention } = serve(
      storedDocument([{ ...REQUESTS, binding: { kind: 'engine', endpoint: BETA } }]),
    )
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B'), engine(BETA, 'meta-llama/Llama-3-8B')]))

    await userEvent.click(trigger())
    await userEvent.click(resetButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Reset figures' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(resets(retention)).toEqual([
      { engine_type: 'Vllm', endpoint: BETA, model: 'meta-llama/Llama-3-8B' },
    ])
    expect(configurationResets(configuration)).toBe(0)

    // The next snapshot carries the reset's moment.
    receive(
      snapshot(
        [
          engine(ALPHA, 'Qwen/Qwen3-8B'),
          engine(BETA, 'meta-llama/Llama-3-8B', { retained_since: since(LATER) }),
        ],
        LATER,
      ),
    )
    expect(trigger(`Retained since ${clock(LATER)}`)).toBeInTheDocument()
  })

  it('asks again when the panel moves to another model mid-confirmation', async () => {
    // The followed engine goes away, so the panel follows the next one.
    const { configuration, retention } = serve(storedDocument([REQUESTS]))
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B'), engine(BETA, 'meta-llama/Llama-3-8B')]))

    await userEvent.click(trigger())
    await userEvent.click(resetButton())
    expect(within(dialog()).getByRole('group', { name: 'Confirm reset' })).toHaveTextContent(
      'Qwen/Qwen3-8B on localhost:8000',
    )

    receive(snapshot([engine(BETA, 'meta-llama/Llama-3-8B')], LATER))

    expect(within(dialog()).queryByRole('group', { name: 'Confirm reset' })).not.toBeInTheDocument()
    expect(dialog()).toHaveTextContent('meta-llama/Llama-3-8B on localhost:8001')
    expect(resetButton()).toBeInTheDocument()
    expect(retention).not.toHaveBeenCalled()
  })

  it('resets an engine whose model name is unreadable under no name', async () => {
    // An engine that refuses to name its model still serves metrics.
    const { configuration, retention } = serve(storedDocument([REQUESTS]))
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, null, { model_metadata_error: 'AuthRequired' })]))

    await userEvent.click(trigger())
    await userEvent.click(resetButton())
    expect(within(dialog()).getByRole('group', { name: 'Confirm reset' })).toHaveTextContent(
      'Reset the retained figures of the unnamed model on localhost:8000?',
    )
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Reset figures' }))

    await waitFor(() => expect(resets(retention)).toEqual([{ engine_type: 'Vllm', endpoint: ALPHA }]))
  })

  it('says so on a read-only dashboard, and offers no retry', async () => {
    const { configuration } = serve(storedDocument([REQUESTS]), answered(503, true))
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B')]))

    await userEvent.click(trigger())
    await userEvent.click(resetButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Reset figures' }))

    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(READ_ONLY)
    expect(resetButton()).toBeDisabled()
  })

  it.each([
    ['the server could not store it', answered(500)],
    ['the server was never reached', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('says the reset failed when %s, and a retry can succeed', async (_, answer) => {
    const { configuration, retention } = serve(storedDocument([REQUESTS]), answer)
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B')]))

    await userEvent.click(trigger())
    await userEvent.click(resetButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Reset figures' }))

    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(FAILED)

    retention.mockImplementation(answered(204))
    await userEvent.click(resetButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Reset figures' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(retention).toHaveBeenCalledTimes(2)
  })

  it('can be reached and used from the keyboard', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { configuration, retention } = serve(storedDocument([REQUESTS]))
    await openPage(configuration)
    receive(snapshot([engine(ALPHA, 'Qwen/Qwen3-8B')]))

    for (let i = 0; i < 50 && document.activeElement !== trigger(); i++) await user.tab()
    expect(trigger()).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(resetButton()).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger()).toHaveFocus()

    await user.keyboard('{Enter}')
    await user.keyboard('{Enter}')
    expect(within(dialog()).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(retention).not.toHaveBeenCalled()

    await user.tab({ shift: true })
    expect(within(dialog()).getByRole('button', { name: 'Reset figures' })).toHaveFocus()
    await user.keyboard('{Enter}')

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(resets(retention)).toEqual([
      { engine_type: 'Vllm', endpoint: ALPHA, model: 'Qwen/Qwen3-8B' },
    ])
    expect(trigger()).toHaveFocus()
  })
})
