import '@/index.css'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { act, render, screen, within } from '@testing-library/react'
import App from '@/App'
import { DASHBOARD_SCHEMA_VERSION } from '@/lib/dashboard/schema'
import { STANDARD_LAYOUT } from '@/lib/dashboard/startingLayouts'
import { serveConfiguration } from '@/test/configurationServer'
import { HF_QWEN, TINYLLAMA, ollamaEngine } from '@/test/ollama'
import { snapshotAt } from '@/test/snapshot'
import { MockWebSocket, substituteWebSocket } from '@/test/websocket'
import type { EngineMetrics, LoadedModel, MetricsSnapshot } from '@/types/metrics'

// Whole pages while their values change, at the sizes a real screen gives them.
// The rules are swept in steadyLayout.test.ts; here nothing else may move the
// boxes either: no table column, no line of words, no plate of a state.

const desktop = { width: window.innerWidth, height: window.innerHeight }
const realWebSocket = globalThis.WebSocket
beforeAll(() => {
  substituteWebSocket()
  return () => {
    globalThis.WebSocket = realWebSocket
  }
})
beforeEach(() => {
  MockWebSocket.instances = []
  window.history.replaceState(null, '', '/')
})
afterEach(() => browserPage.viewport(desktop.width, desktop.height))

const KB = 1024
const MB = 1024 * KB
const GB = 1024 * MB

/** What a page is fed: one number per kind of value, and how its engine does. */
interface Moment {
  percent: number
  /** Watts, as a share of the limit, and degrees. */
  rate: number
  bytes: number
  ms: number
  tps: number | null
  live: number | null
  count: number
  /** Every total of tokens. */
  total: number
  pressure: number
}

const USUAL: Moment = { percent: 42, rate: 4.2 * KB, bytes: 40 * GB, ms: 210, tps: 149.9, live: 38.4, count: 7, total: 4_589_351, pressure: 0 }
const SWEEP: Record<string, Moment> = {
  'an idle host': { ...USUAL, percent: 0, rate: 0, ms: 0, tps: 0, live: 0, count: 0, total: 4_589_361 },
  'an engine without a live rate': { ...USUAL, live: null },
  'next to nothing': { ...USUAL, percent: 0.4, rate: 12, bytes: 200 * KB, ms: 0.4, tps: 0.1, live: 9.9, count: 1, total: 950 },
  'one digit more': { ...USUAL, percent: 9.6, rate: 10 * KB, bytes: 10 * GB, ms: 1000, tps: 10, live: 10, count: 10, total: 9_999_994 },
  'the next unit': { ...USUAL, percent: 99.6, rate: 5.3 * MB, bytes: 900 * MB, ms: 59_990, tps: 12_345, live: 1000, count: 100, total: 999_999_994 },
  'everything at its longest': { ...USUAL, percent: 100, rate: 999.9 * MB, bytes: 121.7 * GB, ms: 5_994_000, tps: 999_999, live: 999_999, count: 9_999, total: 999_900_000_000 },
  'an engine under pressure': { ...USUAL, percent: 97, count: 120, pressure: 3 },
  'nothing to say at all': { ...USUAL, ms: NaN, tps: null, live: null, count: NaN },
}

function snapshotOf(at: number, moment: Moment): MetricsSnapshot {
  const { percent, rate, bytes, ms, tps, live, count, total, pressure } = moment
  const base = snapshotAt(at, percent)
  // What the engine has no reading of.
  const or = (value: number) => (Number.isNaN(value) ? null : value)
  const share = Number.isNaN(count) ? null : percent
  const metrics = {
    tokens_per_sec: live,
    avg_tokens_per_sec: tps,
    per_request_tps: tps,
    prompt_tokens_per_sec: live,
    avg_prompt_tokens_per_sec: tps,
    per_request_prompt_tps: tps,
    total_prompt_tokens: total,
    total_generation_tokens: total,
    ttft_ms: or(ms),
    inter_token_latency_ms: or(ms / 10),
    tpot_ms: or(ms / 10),
    e2e_latency_ms: or(ms),
    queue_time_ms: or(ms / 100),
    avg_batch_size: or(count / 10),
    active_requests: or(count),
    queued_requests: or(count),
    swapped_requests: pressure,
    total_requests: or(count),
    preemptions_total: pressure * 25,
    ttft_goodput_pct: share,
    itl_goodput_pct: share,
    tpot_goodput_pct: share,
    e2e_goodput_pct: share,
    kv_cache_percent: share,
    prefix_cache_hit_rate: share,
    prefix_cache_queries_total: total,
    spec_decode_draft_tokens_total: total,
    spec_decode_accepted_tokens_total: total,
    spec_decode_drafts_total: 1_400_000,
    spec_decode_acceptance_rate: share,
    spec_decode_acceptance_rate_live: live === null ? null : share,
    spec_decode_mean_acceptance_length: or(count / 100),
  } as EngineMetrics
  return {
    ...base,
    gpu: {
      ...base.gpu,
      name: 'NVIDIA GB10',
      temperature_celsius: percent,
      power_watts: percent * 1.2,
      power_limit_watts: 120,
      clock_graphics_mhz: percent * 24,
    },
    cpu: {
      name: 'Cortex-A725',
      aggregate_percent: percent,
      per_core: Array.from({ length: 20 }, (_, id) => ({ id, usage_percent: (percent + id * 7) % 100 })),
    },
    memory: {
      ...base.memory,
      total_bytes: 121.7 * GB,
      display_total_bytes: 128 * GB,
      used_bytes: bytes,
      available_bytes: 121.7 * GB - bytes,
      cached_bytes: bytes / 10,
      gpu_estimated_bytes: bytes / 2,
      is_unified: true,
    },
    disk: { name: '/dev/nvme0n1p2', read_bytes_per_sec: rate, write_bytes_per_sec: rate / 3 },
    network: { name: 'enP7s7', rx_bytes_per_sec: rate / 2, tx_bytes_per_sec: rate },
    engines: [
      {
        engine_type: 'Vllm',
        endpoint: 'http://localhost:8000',
        status: { type: 'Running' },
        model: { name: 'qwen4-35b-a3b' } as never,
        metrics,
        retained_since: 1,
        recent_requests: [],
        deployment_mode: 'Native',
      },
    ],
  }
}

type Placed = [type: string, x: number, y: number, w: number, h: number, form?: string]

const PAGES: Record<string, Placed[]> = {
  overview: [
    ['engine-decode-throughput', 0, 0, 6, 3],
    ['engine-latency', 6, 0, 3, 3],
    ['engine-requests', 9, 0, 3, 3],
    ['gpu-utilization', 0, 3, 6, 3],
    ['gpu-power', 6, 3, 3, 3],
    ['gpu-temperature', 9, 3, 3, 3],
    ['cpu-utilization', 0, 6, 3, 2],
    ['memory', 3, 6, 3, 2],
    ['disk-io', 6, 6, 3, 2],
    ['network-io', 9, 6, 3, 2],
  ],
  'one engine': [
    ['engine-prefill-throughput', 0, 0, 2, 3],
    ['engine-decode-throughput', 2, 0, 2, 3],
    ['engine-latency', 4, 0, 2, 3],
    ['engine-slo-goodput', 6, 0, 2, 3],
    ['engine-requests', 8, 0, 2, 3],
    ['engine-cache', 10, 0, 2, 2],
    ['engine-spec-decode', 10, 2, 2, 1],
    ['gpu-clock', 0, 3, 3, 2],
    ['cpu-cores', 3, 3, 3, 2],
    ['memory', 6, 3, 2, 2],
    ['disk-io', 8, 3, 2, 2],
    ['network-io', 10, 3, 2, 2],
    ['engines-overview', 0, 5, 6, 3],
    ['engine-requests', 6, 5, 3, 3, 'table'],
    ['engine-latency', 9, 5, 3, 3, 'table'],
  ],
  'chosen forms': [
    ['engine-decode-throughput', 0, 0, 3, 2, 'figure'],
    ['engine-decode-throughput', 3, 0, 3, 2, 'table'],
    ['engine-cache', 6, 0, 3, 2, 'gauge'],
    ['engine-cache', 9, 0, 3, 2, 'level'],
    ['engine-slo-goodput', 0, 2, 6, 3, 'gauge'],
    ['engine-slo-goodput', 6, 2, 3, 3, 'figure'],
    ['disk-io', 9, 2, 3, 3, 'columns'],
    ['gpu-temperature', 0, 5, 3, 3, 'figure'],
    ['gpu-power', 3, 5, 3, 3, 'level'],
    ['memory', 6, 5, 3, 3, 'table'],
    ['memory', 9, 5, 3, 3, 'figure'],
  ],
}

const PARTS = 'h3, dl, dt, ul, li, table, tr, th, svg, rect.fill-plot, rect.fill-band'

/** Where every part of every panel stands. What is drawn from a value is left
 *  out, and so is a box around nothing else, which is as wide as its words. */
function boxes(parts = `${PARTS}, div:has(${PARTS})`): string[] {
  return screen.getAllByRole('region').flatMap((panel, i) =>
    [...panel.querySelectorAll(parts)].map((part) => {
      const { left, top, width, height } = part.getBoundingClientRect()
      const at = [left, top, width, height].map((n) => Math.round(n * 2) / 2)
      return `${i} ${panel.ariaLabel}: ${part.tagName} ${at.join(' ')}`
    }),
  )
}

const receive = (snapshot: MetricsSnapshot) =>
  act(() => MockWebSocket.instances.at(-1)!.receive(JSON.stringify(snapshot)))

const placed = (panels: Placed[]) =>
  panels.map(([type, x, y, w, h, form], i) => ({
    id: `${i}`,
    type,
    geometry: { x, y, w, h },
    ...(form && { form }),
  }))

async function show(panels: object[], width: number, height: number, first: MetricsSnapshot) {
  await browserPage.viewport(width, height)
  await document.fonts.ready
  serveConfiguration({
    document: JSON.stringify({
      version: DASHBOARD_SCHEMA_VERSION,
      pages: [{ id: 'p', name: 'P', panels }],
    }),
  })
  render(<App />)
  await screen.findAllByRole('region')
  receive(first)
  // Every panel is laid out again for the size it measures.
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
}

describe('a page whose values change', () => {
  it.each(
    Object.keys(PAGES).flatMap((name) => [
      [name, 1280, 800],
      [name, 1920, 1080],
    ] as const),
  )('moves nothing but words and marks: %s at %i x %i', async (name, width, height) => {
    await show(placed(PAGES[name]), width, height, snapshotOf(1000, USUAL))
    const before = boxes()

    for (const [i, [what, moment]] of Object.entries(SWEEP).entries()) {
      receive(snapshotOf(2000 + i * 1000, moment))
      const after = boxes()
      expect(before.filter((box) => !after.includes(box)), what).toEqual([])
    }
  })
})

describe('a total that counts', () => {
  const page: Placed[] = [
    ['engine-decode-throughput', 0, 0, 6, 3],
    ['engine-decode-throughput', 6, 0, 2, 3],
    ['engine-decode-throughput', 8, 0, 4, 3, 'table'],
    // Four figures that can get smaller for it, and four that would be too small.
    ['engine-decode-throughput', 0, 3, 6, 3, 'figure'],
    ['engine-decode-throughput', 6, 3, 4, 3, 'figure'],
    ['engine-decode-throughput', 10, 3, 1, 3, 'table'],
  ]
  const totals = () =>
    screen.getAllByRole('region').map((panel) => within(panel).getByText(/^4[.,\d]+M?$/).textContent)

  it.each([
    [1280, 800, ['4,589,351', '4,589,351', '4,589,351', '4,589,351', '4.6M', '4.6M']],
    [390, 844, ['4,589,351', '4,589,351', '4.6M', '4.6M', '4.6M', '4.6M']],
  ])('moves where a panel has room, and nothing else does: %i x %i', async (width, height, now) => {
    await show(placed(page), width, height, snapshotOf(1000, USUAL))
    expect(totals()).toEqual(now)
    const before = boxes()

    receive(snapshotOf(2000, { ...USUAL, total: USUAL.total + 40 }))
    expect(totals()).toEqual(now.map((total) => total.replace('351', '391')))
    expect(boxes()).toEqual(before)
  })

  it.each([
    [1280, 800],
    [390, 844],
  ])('is short in every panel whose operator had it shortened: %i x %i', async (width, height) => {
    const short = placed(page).map((panel) => ({ ...panel, shortenTotals: true }))
    await show(short, width, height, snapshotOf(1000, USUAL))
    expect(new Set(totals())).toEqual(new Set(['4.6M']))
    const before = boxes()

    receive(snapshotOf(2000, { ...USUAL, total: 999_999_999 }))
    expect(boxes()).toEqual(before)
  })
})

describe('a panel that lists things', () => {
  /** The columns of a table, its facts and its chart. The rows come and go. */
  const FIXED = 'h3, dl, dt, th, svg'
  const SIZES = [
    [1280, 800],
    [1920, 1080],
    [390, 844],
  ] as const

  it.each(SIZES)('keeps its place for a chart from the first sample: %i x %i', async (width, height) => {
    const page: Placed[] = [
      ['engines-overview', 0, 0, 6, 5],
      ['engines-overview', 6, 0, 3, 5],
    ]
    await show(placed(page), width, height, snapshotOf(1000, SWEEP['nothing to say at all']))
    const before = boxes()
    receive(snapshotOf(2000, USUAL))
    expect(boxes()).toEqual(before)
  })

  it.each(SIZES)('has its columns and facts where they were whatever it lists: %i x %i', async (width, height) => {
    const page: Placed[] = [
      ['inference-timeline', 0, 0, 6, 3],
      ['inference-timeline', 6, 0, 3, 3],
      ['inference-timeline', 9, 0, 2, 3],
      ['gpu-events', 0, 3, 6, 2],
      ['gpu-events', 6, 3, 3, 2],
      ['gpu-events', 9, 3, 2, 2],
    ]
    /** What came in with one sample: an event, and a request of so many ms. */
    const listing = (at: number, event_type: string, ms: number, tokens_per_sec: number) => {
      const snapshot = snapshotOf(at, USUAL)
      snapshot.engines[0].recent_requests = [
        { start_ms: at - ms, end_ms: at, ttft_ms: ms / 2, tokens_per_sec } as never,
      ]
      return {
        ...snapshot,
        gpu_events: [{ timestamp_ms: at, gpu_index: 0, event_type, detail: `${event_type} active` }],
      }
    }
    await show(placed(page), width, height, listing(1_000_000, 'thermal', 90, 9.9))
    const before = boxes(FIXED)
    for (const [i, [event, ms, tps]] of (
      [
        ['throttle', 900, 99.9],
        ['power_brake', 12_340, 1234],
        ['power_brake', 5_994_000, 999_999],
        ...Array.from({ length: 12 }, () => ['thermal', 5_994_000, 999_999]),
      ] as [string, number, number][]
    ).entries()) {
      receive(listing(1_001_000 + i * 1000, event, ms, tps))
      expect(boxes(FIXED), `${event}, ${ms} ms`).toEqual(before)
    }
  })

  it.each(SIZES)('has the facts of an engine where they were when it loads a model: %i x %i', async (width, height) => {
    const page: Placed[] = [
      ['engine-status', 0, 0, 3, 2],
      ['engine-status', 3, 0, 6, 1],
      ['engine-status', 0, 2, 3, 4],
      ['engine-status', 3, 2, 6, 3],
    ]
    const holding = (at: number, loaded: LoadedModel[]) => ({
      ...snapshotOf(at, USUAL),
      engines: [ollamaEngine(loaded)],
    })
    await show(placed(page), width, height, holding(1000, []))
    const before = boxes('h3, dl, dt')
    receive(holding(2000, [TINYLLAMA, HF_QWEN]))
    expect(boxes('h3, dl, dt')).toEqual(before)
  })
})

describe('the Standard page on a 13-inch laptop', () => {
  // As a page made from it is with every rate ticked.
  const panels = STANDARD_LAYOUT.panels().map((panel) =>
    panel.type.endsWith('-throughput') ? { ...panel, series: undefined } : panel,
  )

  it.each([
    [1440, 789],
    [1470, 840],
    // The least of them, and a screen with larger text.
    [1440, 757],
    [1280, 715],
  ])('has the plot of both rates under all their values: %i x %i', async (width, height) => {
    await show(panels, width, height, snapshotOf(1000, SWEEP['everything at its longest']))
    receive(snapshotOf(2000, SWEEP['everything at its longest']))

    for (const name of ['Prefill throughput', 'Decode throughput']) {
      const panel = screen.getByRole('region', { name })
      const values = [...panel.querySelectorAll('[data-panel-header] dd')]
      expect(values.map((value) => value.textContent), name).toEqual(Array(3).fill('999,999tok/s'))

      const plot = panel.querySelector('rect.fill-plot')!.getBoundingClientRect()
      expect(plot.width, name).toBeGreaterThan(110)
      expect(plot.height, name).toBeGreaterThan(60)

      const card = panel.getBoundingClientRect()
      const parts = [...panel.querySelectorAll('h3, dt, dd p, svg text')]
        .map((part) => ({ part, box: part.getBoundingClientRect() }))
        // The label of a minute off the plot.
        .filter(({ box }) => box.right > 0)
      for (const [i, { part, box }] of parts.entries()) {
        const what = `${name}: ${part.textContent}`
        expect(part.scrollWidth, what).toBeLessThanOrEqual(part.clientWidth)
        expect(box.left, what).toBeGreaterThanOrEqual(card.left)
        expect(box.right, what).toBeLessThanOrEqual(card.right)
        expect(box.bottom, what).toBeLessThanOrEqual(card.bottom)
        for (const { part: other, box: its } of parts.slice(0, i)) {
          const over =
            Math.min(box.right, its.right) - Math.max(box.left, its.left) > 1 &&
            Math.min(box.bottom, its.bottom) - Math.max(box.top, its.top) > 1
          expect(over, `${what} over ${other.textContent}`).toBe(false)
        }
      }
    }
  })
})
