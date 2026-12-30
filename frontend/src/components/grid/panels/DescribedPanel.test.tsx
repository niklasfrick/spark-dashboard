import { act, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { DEFAULT_TIME_WINDOW, type DashboardPanel } from '@/lib/dashboard/schema'
import type { MetricsHistoryStore } from '@/lib/metricsHistoryStore'
import { snapshotAt } from '@/test/snapshot'
import { METRIC_GROUPS, type EngineMetrics, type EngineSnapshot } from '@/types/metrics'
import { PanelFrameContext, type PanelHeader } from '../panelFrame'
import { DescribedPanel } from './DescribedPanel'

vi.mock('@/components/charts/TrendPlot', () => import('@/test/trendPlot'))

const vllm = (metrics: Partial<EngineMetrics>, over: Partial<EngineSnapshot> = {}): EngineSnapshot => ({
  engine_type: 'Vllm',
  endpoint: 'http://localhost:8000',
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
  metric_groups: [...METRIC_GROUPS],
  metrics: metrics as EngineMetrics,
  retained_since: null,
  recent_requests: [],
  deployment_mode: 'Native',
  ...over,
})

/** Draws a panel on its own, and answers with the header it last reported. */
function show(type: DashboardPanel['type'], over: Partial<DashboardPanel>, engines: EngineSnapshot[]) {
  const panel: DashboardPanel = {
    id: 'panel',
    type,
    geometry: { x: 0, y: 0, w: 3, h: 3 },
    binding: FOLLOW,
    window: DEFAULT_TIME_WINDOW,
    ...over,
  }
  let header: PanelHeader | null = null
  let store!: MetricsHistoryStore
  const frame = {
    size: { width: 320, height: 240 },
    report: (next: PanelHeader | null) => {
      header = next
    },
  }
  function Store() {
    const held = useMetricsStore()
    useEffect(() => {
      store = held
    }, [held])
    return null
  }
  render(
    <MetricsStoreProvider>
      <Store />
      <PanelFrameContext.Provider value={frame}>
        <DescribedPanel panel={panel} />
      </PanelFrameContext.Provider>
    </MetricsStoreProvider>,
  )
  act(() => {
    for (const ts of [1000, 2000, 3000, 4000]) store.ingest({ ...snapshotAt(ts), engines })
  })
  return () => header!
}

describe('DescribedPanel on an engine', () => {
  it('names the model and reports which value is outside its limits, since when', () => {
    const header = show('engine-cache', { form: 'level' }, [
      vllm({ kv_cache_percent: 92, prefix_cache_hit_rate: 40 }),
    ])

    expect(screen.getByRole('img', { name: 'KV cache 92 % of 100' })).toBeInTheDocument()
    expect(header().source).toMatch(/Qwen3-8B/)
    expect(header().several).toBe(true)
    expect(header().at).toBe(4000)
    expect(header().excursions).toMatchObject([
      { reading: { label: 'KV cache' }, state: { level: 'critical', since: 1000 } },
    ])
  })

  it('draws only the series the operator chose', () => {
    show('engine-cache', { form: 'level', series: ['prefix-hit'] }, [
      vllm({ kv_cache_percent: 92, prefix_cache_hit_rate: 40 }),
    ])
    expect(screen.getByRole('img', { name: 'Prefix hit 40 % of 100' })).toBeInTheDocument()
    expect(screen.queryByText('KV cache')).not.toBeInTheDocument()
  })

  it('says that an engine drafts nothing, in place of a table of zeros', () => {
    show('engine-spec-decode', {}, [vllm({})])
    expect(screen.getByText('No drafts')).toBeInTheDocument()
    expect(screen.getByText(/is not using speculative decoding/)).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('says what an engine does not report', () => {
    show('engine-experts', {}, [vllm({}, { metric_groups: ['Throughput'] })])
    expect(screen.getByText('Not reported')).toBeInTheDocument()
    expect(screen.getByText(/does not report/)).toBeInTheDocument()
  })
})

describe('DescribedPanel on the host', () => {
  it('says that the host does not report a value, and not its memory size', () => {
    show('memory', { series: ['gpu'] }, [])
    expect(screen.getByText('Not reported')).toBeInTheDocument()
    expect(screen.getByText('This host does not report GPU.')).toBeInTheDocument()
  })
})

describe('DescribedPanel in a form its box cannot hold', () => {
  it('tells the frame which form the operator asked for', () => {
    const header = show('gpu-temperature', { form: 'stacked' }, [])
    // One value has no parts to stack.
    expect(header().insteadOf).toBe('stacked')
    expect(header().readings).toMatchObject([{ now: { state: 'value', value: 40 } }])
  })
})
