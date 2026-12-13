import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import { useEffect } from 'react'
import { GridPanel } from '@/components/grid/GridPanel'
import { LogStreamProvider } from '@/hooks/LogStreamProvider'
import { PageSelectionProvider } from '@/hooks/PageSelectionProvider'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import { usePageSelection } from '@/hooks/usePageSelection'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { DEFAULT_TIME_WINDOW, type DashboardPanel } from '@/lib/dashboard/schema'
import type { EngineMetrics, EngineSnapshot, GpuMetrics, MetricsSnapshot } from '@/types/metrics'

// The page-level selection (#81): what every `follow` panel on a page defers
// to. The panels are the real ones, rendered through the real frame; only the
// affordance that changes the selection is local to this spec, because the UI
// for changing it ships later (#84/#85) and the machinery has to be right
// first.
vi.mock('@/components/charts/TimeSeriesChart', () => ({
  TimeSeriesChart: (props: { data?: Array<{ timestamp: number; value: number }> }) => {
    // The store serves 60 rows from the first snapshot on, so the spec reads
    // the live edge, not every value. It lives in an attribute, not text, so
    // text assertions only ever match what the panels themselves render.
    const rows = props.data ?? []
    return (
      <div
        data-testid="chart"
        data-rows={String(rows.length)}
        data-last={String(rows.at(-1)?.value ?? '')}
        data-first-ts={String(rows[0]?.timestamp ?? '')}
      />
    )
  },
}))

const ALPHA = 'http://localhost:8000'
const BETA = 'http://localhost:8001'

function makeGpu(index: number, utilization: number): GpuMetrics {
  return {
    index,
    name: `NVIDIA Alpha ${index}`,
    utilization_percent: utilization,
    memory_total_bytes: null,
    memory_used_bytes: null,
    temperature_celsius: 40 + index,
    power_watts: 100 + index,
    power_limit_watts: 300,
    clock_graphics_mhz: 2000 + index,
    clock_sm_mhz: null,
    clock_memory_mhz: null,
    fan_speed_percent: null,
    pcie_rx_bytes_per_sec: null,
    pcie_tx_bytes_per_sec: null,
  }
}

function makeEngine(endpoint: string, tokensPerSec: number): EngineSnapshot {
  return {
    engine_type: 'Vllm',
    endpoint,
    status: { type: 'Running' },
    model: {
      name: 'Qwen/Qwen3-8B',
      parameter_size: null,
      quantization: null,
      precision: null,
      tensor_type: null,
      model_type: null,
      pipeline_tag: null,
      hf_org: null,
      avatar_url: null,
    },
    metrics: { tokens_per_sec: tokensPerSec } as EngineMetrics,
    retained_since: null,
    recent_requests: [],
    deployment_mode: 'Native',
  }
}

function snapshot(): MetricsSnapshot {
  const gpus = [makeGpu(0, 11), makeGpu(1, 77)]
  return {
    timestamp_ms: 1000,
    gpu: gpus[0],
    gpus,
    cpu: { name: 'CPU', aggregate_percent: 25, per_core: [] },
    memory: {
      total_bytes: 128,
      used_bytes: 64,
      available_bytes: 64,
      cached_bytes: 8,
      gpu_estimated_bytes: null,
      gpu_memory_total_bytes: null,
      gpu_memory_used_bytes: null,
      is_unified: true,
    },
    disk: { name: 'disk', read_bytes_per_sec: 1, write_bytes_per_sec: 2 },
    network: { name: 'net', rx_bytes_per_sec: 3, tx_bytes_per_sec: 4 },
    engines: [makeEngine(ALPHA, 120), makeEngine(BETA, 640)],
    gpu_events: [],
  }
}

function panel(id: string, type: string): DashboardPanel {
  return {
    id,
    type,
    geometry: { x: 0, y: 0, w: 3, h: 3 },
    binding: FOLLOW,
    window: DEFAULT_TIME_WINDOW,
  }
}

/** Stand-ins for the selector UI that ships with #84/#85. */
function SelectGpu({ index }: { index: number | null }) {
  const { selectGpu } = usePageSelection()
  return (
    <button type="button" onClick={() => selectGpu(index)}>
      Select GPU {index ?? 'default'}
    </button>
  )
}

function SelectEngine({ endpoint }: { endpoint: string }) {
  const { selectEngine } = usePageSelection()
  return (
    <button type="button" onClick={() => selectEngine({ kind: 'engine', endpoint })}>
      Select {endpoint}
    </button>
  )
}

function SelectAllModels() {
  const { selectEngine } = usePageSelection()
  return (
    <button type="button" onClick={() => selectEngine({ kind: 'all' })}>
      Select all models
    </button>
  )
}

function ClearEngine() {
  const { selectEngine } = usePageSelection()
  return (
    <button type="button" onClick={() => selectEngine(null)}>
      Clear engine
    </button>
  )
}

function Ingest() {
  const store = useMetricsStore()
  useEffect(() => {
    store.ingest(snapshot())
  }, [store])
  return null
}

function Page() {
  return (
    <MetricsStoreProvider>
      <Ingest />
      <PageSelectionProvider>
        <SelectGpu index={1} />
        <SelectGpu index={null} />
        <SelectEngine endpoint={BETA} />
        <GridPanel panel={panel('util', 'gpu-utilization')} />
        <GridPanel panel={panel('temp', 'gpu-temperature')} />
        <GridPanel
          panel={{ ...panel('pinned', 'gpu-utilization'), title: 'Pinned to GPU 0', binding: { kind: 'gpu', index: 0 } }}
        />
        <GridPanel panel={panel('decode', 'engine-decode-throughput')} />
        <GridPanel panel={panel('requests', 'engine-requests')} />
        <GridPanel
          panel={{
            ...panel('pinned-engine', 'engine-decode-throughput'),
            title: 'Pinned to Alpha',
            binding: { kind: 'engine', endpoint: ALPHA },
          }}
        />
      </PageSelectionProvider>
    </MetricsStoreProvider>
  )
}

function region(name: string): HTMLElement {
  return screen.getByRole('region', { name })
}

function click(name: string) {
  act(() => screen.getByRole('button', { name }).click())
}

describe('the page-level GPU selection', () => {
  it('starts on the primary GPU, moves every following panel together, and leaves pins alone', () => {
    render(<Page />)

    // Nothing chosen: the page follows the host's primary GPU.
    expect(within(region('GPU Utilization')).getByText('11')).toBeInTheDocument()
    expect(within(region('GPU Temp')).getByText('40')).toBeInTheDocument()

    click('Select GPU 1')

    // One selection change, and every following panel moved with it — value and
    // chart series, so no panel is showing another GPU's numbers.
    const util = region('GPU Utilization')
    expect(within(util).getByText('77')).toBeInTheDocument()
    expect(within(util).getByTestId('chart')).toHaveAttribute('data-last', '77')
    expect(within(region('GPU Temp')).getByText('41')).toBeInTheDocument()

    // The pinned panel stayed where it was pinned.
    expect(within(region('Pinned to GPU 0')).getByText('11')).toBeInTheDocument()

    click('Select GPU default')
    expect(within(region('GPU Utilization')).getByText('11')).toBeInTheDocument()
  })
})

describe('a page configured for all models', () => {
  function AllModelsPage() {
    return (
      <MetricsStoreProvider>
        {/* The log stream store, because choosing one engine resolves the log
            panel to a real stream — exactly what the yield-to-choice spec does. */}
        <LogStreamProvider>
          <Ingest />
          <PageSelectionProvider source={{ kind: 'all' }}>
            <SelectEngine endpoint={ALPHA} />
            <GridPanel panel={panel('decode', 'engine-decode-throughput')} />
            <GridPanel panel={panel('status', 'engine-status')} />
            <GridPanel panel={panel('logs', 'logs')} />
            <GridPanel
              panel={{
                ...panel('pinned-engine', 'engine-decode-throughput'),
                title: 'Pinned to Alpha',
                binding: { kind: 'engine', endpoint: ALPHA },
              }}
            />
          </PageSelectionProvider>
        </LogStreamProvider>
      </MetricsStoreProvider>
    )
  }

  it('shows the combined figures on following panels and leaves pins alone', () => {
    render(<AllModelsPage />)

    const decode = region('Decode Throughput')
    expect(within(decode).getByText('760.0')).toBeInTheDocument()
    // The combined figure wears the aggregate's own name, never an engine's.
    expect(within(decode).getByText('All models')).toBeInTheDocument()
    expect(within(region('Pinned to Alpha')).getByText('120.0')).toBeInTheDocument()
  })

  it('explains itself on the panels that are per-engine by nature', () => {
    render(<AllModelsPage />)

    expect(
      within(region('Engine')).getByText(/Engine identity is per-engine/),
    ).toBeInTheDocument()
    expect(within(region('Logs')).getByText(/Logs are per-engine/)).toBeInTheDocument()
  })

  it('yields to a session choice, which is the operator asking for one engine now', () => {
    render(<AllModelsPage />)

    click(`Select ${ALPHA}`)

    expect(within(region('Decode Throughput')).getByText('120.0')).toBeInTheDocument()
  })
})

describe('the page-level engine selection', () => {
  it('starts on the running engine and moves every following panel together', () => {
    render(<Page />)

    // Nothing chosen: the page follows the first running engine.
    expect(within(region('Decode Throughput')).getByText('120.0')).toBeInTheDocument()
    expect(within(region('Pinned to Alpha')).getByText('120.0')).toBeInTheDocument()

    click(`Select ${BETA}`)

    // Both following panels moved to the other engine…
    expect(within(region('Decode Throughput')).getByText('640.0')).toBeInTheDocument()
    expect(within(region('Requests')).getByText('vLLM localhost:8001')).toBeInTheDocument()
    // …and the pinned one stayed on the engine it names.
    expect(within(region('Pinned to Alpha')).getByText('120.0')).toBeInTheDocument()
  })
})

describe('the automatic engine selection', () => {
  it('opens on the engine reporting metrics, not a running one that reports none, and writes nothing', () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      function Silent() {
        const store = useMetricsStore()
        useEffect(() => {
          const snap = snapshot()
          snap.engines = [{ ...makeEngine(ALPHA, 120), metric_groups: [] }, makeEngine(BETA, 640)]
          store.ingest(snap)
        }, [store])
        return null
      }
      render(
        <MetricsStoreProvider>
          <Silent />
          <PageSelectionProvider>
            <GridPanel panel={panel('decode', 'engine-decode-throughput')} />
          </PageSelectionProvider>
        </MetricsStoreProvider>,
      )

      expect(within(region('Decode Throughput')).getByText('640.0')).toBeInTheDocument()
      const writes = fetchMock.mock.calls.filter(
        ([, init]) => init?.method !== undefined,
      )
      expect(writes).toHaveLength(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('a session choice of all models', () => {
  // What engine rotation starts every cycle with: the session layer pointing a
  // page at the combined view, whatever the page's own source says.
  function OneEnginePage() {
    return (
      <MetricsStoreProvider>
        <Ingest />
        <PageSelectionProvider source={{ kind: 'engine', endpoint: BETA }}>
          <SelectAllModels />
          <ClearEngine />
          <GridPanel panel={panel('decode', 'engine-decode-throughput')} />
          <GridPanel
            panel={{
              ...panel('pinned-engine', 'engine-decode-throughput'),
              title: 'Pinned to Alpha',
              binding: { kind: 'engine', endpoint: ALPHA },
            }}
          />
        </PageSelectionProvider>
      </MetricsStoreProvider>
    )
  }

  it('shows the combined figures over a source naming one engine, and clears back to it', () => {
    render(<OneEnginePage />)

    // The page's own source: Beta.
    expect(within(region('Decode Throughput')).getByText('640.0')).toBeInTheDocument()

    click('Select all models')

    const decode = region('Decode Throughput')
    expect(within(decode).getByText('760.0')).toBeInTheDocument()
    expect(within(decode).getByText('All models')).toBeInTheDocument()
    expect(within(region('Pinned to Alpha')).getByText('120.0')).toBeInTheDocument()

    // Clearing the choice hands the page back to its source, not to the host.
    click('Clear engine')
    expect(within(region('Decode Throughput')).getByText('640.0')).toBeInTheDocument()
  })
})
