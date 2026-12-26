import { act, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { describe, expect, it } from 'vitest'
import { GridPanel } from '@/components/grid/GridPanel'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { DEFAULT_TIME_WINDOW, type DashboardPanel } from '@/lib/dashboard/schema'
import type { EngineMetrics, EngineSnapshot, MetricsSnapshot } from '@/types/metrics'
import '@/index.css'

// An engine panel in its own box (#81): which form it draws, how large its
// table is and whether a name is cut short all follow a measured size, which
// only a real layout engine produces. The thresholds are unit-tested in
// mode.test.ts; this spec holds whole panels to their boxes.

function engine(endpoint: string, name: string): EngineSnapshot {
  return {
    engine_type: 'Vllm',
    endpoint,
    status: { type: 'Running' },
    model: {
      name,
      parameter_size: null,
      quantization: null,
      precision: null,
      tensor_type: null,
      model_type: null,
      pipeline_tag: null,
      hf_org: null,
      avatar_url: null,
    },
    metrics: {
      tokens_per_sec: 1061.4,
      avg_tokens_per_sec: 700.4,
      per_request_tps: 32.3,
      prompt_tokens_per_sec: 12_345,
      avg_prompt_tokens_per_sec: 3511,
      per_request_prompt_tps: 10_675,
      total_prompt_tokens: 20_800_000,
      total_generation_tokens: 4_200_000,
      ttft_ms: 362,
      inter_token_latency_ms: 30,
      tpot_ms: 31,
      e2e_latency_ms: 4170,
      queue_time_ms: 3,
      avg_batch_size: 98.5,
      active_requests: 22,
      queued_requests: 3,
      swapped_requests: 3,
      total_requests: 35_620,
      preemptions_total: 76,
      ttft_goodput_pct: 87.2,
      itl_goodput_pct: 97.6,
      tpot_goodput_pct: 98.8,
      e2e_goodput_pct: 88.1,
      kv_cache_percent: 74,
      prefix_cache_hit_rate: 60,
      prefix_cache_queries_total: 20_800_000,
      spec_decode_draft_tokens_total: 4_200_000,
      spec_decode_accepted_tokens_total: 2_800_000,
      spec_decode_drafts_total: 1_400_000,
      spec_decode_acceptance_rate: 68,
      spec_decode_acceptance_rate_live: 71,
      spec_decode_mean_acceptance_length: 2.04,
      experts_total: 3072,
      experts_on_gpu: 1791,
      expert_gpu_cache_mib: 41_984,
      expert_host_ram_mib: 70_963,
    } as EngineMetrics,
    retained_since: 1,
    recent_requests: [],
    deployment_mode: 'Native',
  }
}

function snapshot(ts: number): MetricsSnapshot {
  return {
    timestamp_ms: ts,
    gpu: {
      index: 0,
      name: 'GPU 0',
      utilization_percent: 76,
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
    engines: [
      engine('http://127.0.0.1:8000', 'Qwen/Qwen3-32B'),
      engine('http://127.0.0.1:8001', 'meta-llama/Llama-3.1-8B-Instruct'),
    ],
    gpu_events: [],
  }
}

function Ingest() {
  const store = useMetricsStore()
  useEffect(() => {
    for (let ts = 1000; ts <= 60_000; ts += 1000) store.ingest(snapshot(ts))
  }, [store])
  return null
}

async function show(
  type: DashboardPanel['type'],
  width: number,
  height: number,
  extra: Partial<DashboardPanel> = {},
) {
  const panel: DashboardPanel = {
    id: 'panel',
    type,
    geometry: { x: 0, y: 0, w: 1, h: 1 },
    binding: FOLLOW,
    window: DEFAULT_TIME_WINDOW,
    ...extra,
  }
  const view = render(
    <MetricsStoreProvider>
      <Ingest />
      <div style={{ width, height }}>
        <GridPanel panel={panel} />
      </div>
    </MetricsStoreProvider>,
  )
  await waitFor(() => expect(view.container.querySelector('b, dl')).toBeTruthy())
  await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  return view
}

const TYPES = [
  'engine-prefill-throughput',
  'engine-decode-throughput',
  'engine-latency',
  'engine-requests',
  'engine-slo-goodput',
  'engine-cache',
  'engine-spec-decode',
  'engine-experts',
] as const

// Cells of a 1920, a 1280 and an 820 px page, a phone's, and the smallest one.
const SIZES = [
  [932, 350],
  [472, 378],
  [374, 220],
  [312, 272],
  [206, 180],
  [206, 86],
  [129, 272],
  [100, 180],
] as const

describe('an engine panel in the product stylesheet', () => {
  it.each(TYPES)('keeps the names and values of %s whole at every size', async (type) => {
    for (const [width, height] of SIZES) {
      const { container, unmount } = await show(type, width, height)
      const box = container.querySelector('section')!.getBoundingClientRect()
      const list = container.querySelector('table')?.parentElement
      for (const part of container.querySelectorAll('b, dt, tbody th, svg text')) {
        const { left, right, top, bottom } = part.getBoundingClientRect()
        // A clock label that is off the plot waits far outside it, and a row
        // or a total past the last whole one is scrolled or wrapped out of
        // sight.
        if (right < -5000) continue
        if (list?.contains(part) && top >= list.getBoundingClientRect().bottom - 1) continue
        const line = part.closest('dl')?.getBoundingClientRect()
        if (line && top >= line.bottom) continue
        const what = `${part.textContent} at ${width} x ${height}`
        expect(left, `left of ${what}`).toBeGreaterThanOrEqual(box.left)
        expect(right, `right of ${what}`).toBeLessThanOrEqual(box.right)
        expect(top, `top of ${what}`).toBeGreaterThanOrEqual(box.top)
        expect(bottom, `bottom of ${what}`).toBeLessThanOrEqual(box.bottom)
      }
      unmount()
    }
  })

  it('keeps the plate of a state off the name of its row', async () => {
    for (const [width, height] of SIZES) {
      const { container, unmount } = await show('engine-cache', width, height, { form: 'line' })
      const plate = container.querySelector('[data-state="warning"]')!.getBoundingClientRect()
      const name = document.createRange()
      name.selectNodeContents(screen.getByText('KV cache'))
      const words = name.getBoundingClientRect()
      const apart = Math.max(plate.top - words.bottom, plate.left - words.right)
      expect(apart, `${width} x ${height}`).toBeGreaterThanOrEqual(4)
      unmount()
    }
  })

  it('draws rows of a trend where there is height for them, and a list where not', async () => {
    const roomy = await show('engine-latency', 312, 272)
    expect(roomy.container.querySelector('[role="img"]')).not.toBeNull()
    roomy.unmount()

    const low = await show('engine-latency', 312, 180)
    expect(low.container.querySelector('[role="img"]')).toBeNull()
    expect(low.container.querySelectorAll('tbody tr')).toHaveLength(6)
  })

  it('cuts no name in a table short, down to a sliver of a panel', async () => {
    for (const type of TYPES) {
      for (const width of [312, 206, 129, 110, 100]) {
        const { container, unmount } = await show(type, width, 272, { form: 'table' })
        for (const name of container.querySelectorAll('tbody th')) {
          expect(name.scrollWidth, `${name.textContent} at ${width}`).toBeLessThanOrEqual(
            name.clientWidth + 1,
          )
        }
        unmount()
      }
    }
  })

  it('cuts no name beside a row of a trend short, or lists the values instead', async () => {
    for (const type of [...TYPES, 'disk-io', 'network-io'] as const) {
      for (const form of ['line', 'columns'] as const) {
        for (const [width, height] of [
          [206, 180],
          [206, 273],
          [312, 180],
          [312, 366],
        ]) {
          const { container, unmount } = await show(type, width, height, { form })
          for (const name of container.querySelectorAll('p.truncate')) {
            expect(
              name.scrollWidth,
              `${name.textContent} of ${type} as ${form} at ${width} x ${height}`,
            ).toBeLessThanOrEqual(name.clientWidth + 1)
          }
          unmount()
        }
      }
    }
  }, 60_000)

  it('drops a unit before a digit in the narrowest panel', async () => {
    const { container } = await show('engine-requests', 61, 272)
    for (const value of container.querySelectorAll('tbody b')) {
      const cell = value.closest('td')!.getBoundingClientRect()
      expect(value.getBoundingClientRect().right, value.textContent!).toBeLessThanOrEqual(
        cell.right + 2,
      )
    }
  })

  it('has rows of a table that do not fit scrolled to, by keyboard too', async () => {
    const { container } = await show('engine-latency', 206, 86)
    const list = container.querySelector<HTMLElement>('[aria-label="All values"]')!
    expect(list.tabIndex).toBe(0)
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
  })
})

/** The bottom edge in px of each row of a list that shows at all, and its own. */
function rowsAndEdge(list: Element, rows: string) {
  const edge = list.getBoundingClientRect().bottom
  const shown = [...list.querySelectorAll(rows)]
    .map((row) => row.getBoundingClientRect())
    .filter(({ top }) => top < edge - 1)
  return { edge, bottoms: shown.map(({ bottom }) => bottom) }
}

describe('a list with more rows than its panel has room for', () => {
  it.each([
    [206, 86],
    [206, 180],
    [312, 86],
    [472, 122],
    [100, 86],
    [100, 180],
    [61, 180],
  ])('shows only whole engines at %i x %i', async (width, height) => {
    const { container } = await show('engines-overview', width, height)
    const list = container.querySelector('[aria-label="Engines"]')!
    const { edge, bottoms } = rowsAndEdge(list, 'tbody tr')
    expect(bottoms.length).toBeGreaterThan(0)
    for (const bottom of bottoms) expect(bottom).toBeLessThanOrEqual(edge + 1)
  })

  it.each([
    [206, 180],
    [312, 180],
  ])('shows only whole facts of an engine at %i x %i', async (width, height) => {
    const { container } = await show('engine-status', width, height)
    const list = container.querySelector('dl')!.closest('.overflow-y-auto')!
    const { edge, bottoms } = rowsAndEdge(list, 'dl > div')
    expect(bottoms.length).toBeGreaterThan(0)
    for (const bottom of bottoms) expect(bottom).toBeLessThanOrEqual(edge + 1)
  })
})

describe('the engines of a host in a panel one column wide', () => {
  // A twelfth of a 1280 and of an 820 px page.
  it.each([100, 61])('names each engine whole over its value, %i px wide', async (width) => {
    const { container } = await show('engines-overview', width, 272)
    const names = [...container.querySelectorAll('tbody p:first-child')].slice(0, 2)
    expect(names.map((name) => name.textContent)).toEqual(['All', 'Qwen3-32B'])
    for (const name of names) {
      expect(name.scrollWidth, name.textContent!).toBeLessThanOrEqual(name.clientWidth)
      expect(name.scrollHeight, name.textContent!).toBeLessThanOrEqual(name.clientHeight)
    }
  })
})
