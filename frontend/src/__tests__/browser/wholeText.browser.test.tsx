import '@/index.css'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { act, fireEvent, render, within } from '@testing-library/react'
import { useEffect } from 'react'
import { GridPanel } from '@/components/grid/GridPanel'
import { LogStreamProvider } from '@/hooks/LogStreamProvider'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import { PageSelectionContext } from '@/hooks/usePageSelection'
import { FOLLOW, type PanelBinding } from '@/lib/dashboard/bindings'
import { PANEL_DESCRIPTIONS, type DescribedPanelType } from '@/lib/dashboard/descriptions'
import { NARROW_PX } from '@/components/grid/panels/mode'
import { offeredForms, selectableSeries } from '@/lib/dashboard/forms'
import { DEFAULT_TIME_WINDOW } from '@/lib/dashboard/schema'
import type { PanelType } from '@/lib/dashboard/panels'
import { LINE_LIMIT } from '@/lib/logStreamStore'
import { INFERNIX_GROUPS, LLAMA_CPP_GROUPS } from '@/test/engineGroups'
import { HF_QWEN, TINYLLAMA, ollamaEngine } from '@/test/ollama'
import { snapshotAt } from '@/test/snapshot'
import { MockWebSocket, substituteWebSocket } from '@/test/websocket'
import type { EngineMetrics, EngineSnapshot, MetricsSnapshot } from '@/types/metrics'

// No word and no number of a panel is cut or leaves it, whatever the type, the
// form, the size, the state and the values. Every type in every form it offers
// is on one page per size, since most of the time goes into opening pages.

// The fallback face has other widths, and all room is measured with this one.
beforeAll(async () => {
  await Promise.all(['14px "Nunito Sans"', '700 14px "Nunito Sans"'].map((font) => document.fonts.load(font)))
})

const GB = 1024 ** 3
const MB = 1024 ** 2

/** What the host reads: `load` is the share of every limited scale that is in
 *  use, and `rate` and `ms` set the length of values and of scales. */
interface Moment {
  temp: number
  load: number
  kv: number
  rate: number
  ms: number
  swapped: number
  /** The engine has served nothing since it started, and reports less. */
  waiting?: true
}

const MOMENTS: Record<string, Moment> = {
  // The longest numbers a scale can have.
  normal: { temp: 69, load: 0.79, kv: 69, rate: 780 * MB, ms: 80_000, swapped: 0 },
  // The longest a value can be, in both states.
  warning: { temp: 84, load: 0.94, kv: 89, rate: 999.9 * MB, ms: 3_599_000, swapped: 0 },
  critical: { temp: 100, load: 1, kv: 100, rate: 999.9 * MB, ms: 3_599_000, swapped: 9_999 },
  waiting: { temp: 40, load: 0, kv: 0, rate: 0, ms: 0, swapped: 0, waiting: true },
}

function snapshotOf(at: number, { temp, load, kv, rate, ms, swapped, waiting }: Moment): MetricsSnapshot {
  const base = snapshotAt(at, 100)
  const total = 121.7 * GB
  const or = <T,>(value: T) => (waiting ? null : value)
  const metrics = {
    tokens_per_sec: or(999_999),
    avg_tokens_per_sec: or(999_999),
    per_request_tps: or(999_999),
    prompt_tokens_per_sec: or(999_999),
    avg_prompt_tokens_per_sec: or(999_999),
    per_request_prompt_tps: or(999_999),
    total_prompt_tokens: 999_900_000,
    total_generation_tokens: 999_900_000_000,
    ttft_ms: or(ms),
    inter_token_latency_ms: or(ms),
    tpot_ms: or(ms),
    e2e_latency_ms: or(ms),
    queue_time_ms: or(ms),
    avg_batch_size: or(999.9),
    active_requests: waiting ? 0 : 9_999,
    queued_requests: waiting ? 0 : 9_999,
    swapped_requests: swapped,
    total_requests: 9_999_999,
    preemptions_total: waiting ? 0 : 9_999_999,
    request_slots: 9_999,
    ttft_goodput_pct: or(88.8),
    itl_goodput_pct: or(88.8),
    tpot_goodput_pct: or(88.8),
    e2e_goodput_pct: or(88.8),
    kv_cache_percent: kv,
    prefix_cache_hit_rate: or(100),
    prefix_cache_queries_total: 999_900_000,
    spec_decode_draft_tokens_total: 999_900_000,
    spec_decode_accepted_tokens_total: 999_900_000,
    spec_decode_drafts_total: 999_900_000,
    spec_decode_acceptance_rate: or(100),
    spec_decode_acceptance_rate_live: or(100),
    spec_decode_mean_acceptance_length: or(99.99),
    experts_total: 9_999,
    experts_on_gpu: 9_999,
    expert_gpu_cache_mib: 999.9 * 1024,
    expert_host_ram_mib: 999.9 * 1024,
  } as EngineMetrics
  return {
    ...base,
    gpu: {
      ...base.gpu,
      name: 'NVIDIA RTX PRO 6000 Blackwell',
      temperature_celsius: temp,
      power_watts: 600 * load,
      power_limit_watts: 600,
      clock_graphics_mhz: 9_999,
      fan_speed_percent: 100,
      memory_used_bytes: 95.6 * GB,
      memory_total_bytes: 95.6 * GB,
      pcie_rx_bytes_per_sec: rate,
      pcie_tx_bytes_per_sec: rate,
    },
    cpu: {
      name: 'Cortex-X925',
      aggregate_percent: 100 * load,
      per_core: Array.from({ length: 20 }, (_, id) => ({ id, usage_percent: 100 })),
    },
    memory: {
      ...base.memory,
      total_bytes: total,
      display_total_bytes: 128 * GB,
      // A host's memory has its warning higher than the others.
      used_bytes: total * load,
      available_bytes: total * (1 - load),
      cached_bytes: 10 * GB,
      gpu_estimated_bytes: 60 * GB * load,
      swap_total_bytes: 999.9 * GB,
      swap_used_bytes: 999.9 * MB,
      pressure_some_avg10_percent: or(99.99),
      is_unified: true,
    },
    disk: { name: '/dev/nvme0n1p2', read_bytes_per_sec: rate, write_bytes_per_sec: rate },
    network: { name: 'enP7s7', rx_bytes_per_sec: rate, tx_bytes_per_sec: rate },
    engines: [
      {
        engine_type: 'Vllm',
        endpoint: 'http://localhost:8000',
        status: { type: 'Running' },
        model: { name: 'Qwen/Qwen3-Coder-480B-A35B-Instruct' } as never,
        metrics,
        retained_since: 1,
        recent_requests: [],
        deployment_mode: 'Native',
        ...(waiting && { metric_groups: [...INFERNIX_GROUPS, 'SpeculativeDecoding', 'ExpertPlacement'] }),
      },
    ],
  }
}

/** The longest a state is counted: "for 14 min 55 s". */
const HELD_S = 895

function Ingest({ moment }: { moment: Moment }) {
  const store = useMetricsStore()
  useEffect(() => {
    const seconds = Array.from({ length: HELD_S / 5 + 1 }, (_, i) => i * 5)
    store.backfill(seconds.map((s) => snapshotOf(1_798_326_000_000 + s * 1000, moment)))
  }, [store, moment])
  return null
}

/** Every type in every form, with all its series and with the first of them. */
const PANELS = (Object.keys(PANEL_DESCRIPTIONS) as DescribedPanelType[]).flatMap((type) => {
  const first = selectableSeries(type).slice(0, 1).map(({ id }) => id)
  return offeredForms(type).flatMap((form) => [
    { name: `${type} as ${form}`, type, form },
    ...(first.length > 0 ? [{ name: `${type} as ${form} (${first})`, type, form, series: first }] : []),
  ])
})

/** Every panel there is, each in a box of this size. */
async function showAll(moment: Moment, width: number, height: number) {
  const view = render(
    <MetricsStoreProvider>
      <Ingest moment={moment} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {PANELS.map(({ name, ...shown }) => (
          <div key={name} data-case={name} style={{ width, height }}>
            <GridPanel
              panel={{
                id: name,
                ...shown,
                geometry: { x: 0, y: 0, w: 1, h: 1 },
                binding: FOLLOW,
                window: DEFAULT_TIME_WINDOW,
              }}
            />
          </div>
        ))}
      </div>
    </MetricsStoreProvider>,
  )
  await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  return view
}

const pen = document.createElement('canvas').getContext('2d')!

/** The ink of a line of text: its line box is higher than its letters. */
function inkOf(text: string, el: Element, line: DOMRect): Ink {
  const { fontWeight, fontSize, fontFamily, whiteSpace } = getComputedStyle(el)
  pen.font = `${fontWeight} ${fontSize} ${fontFamily}`
  const { fontBoundingBoxAscent, actualBoundingBoxAscent, actualBoundingBoxDescent } = pen.measureText(text)
  const baseline = line.top + fontBoundingBoxAscent
  // The space at a line's end hangs over it.
  const hanging = whiteSpace === 'pre-wrap' ? pen.measureText(' ').width : 0
  return {
    left: line.left,
    right: line.right - hanging,
    top: baseline - actualBoundingBoxAscent,
    bottom: baseline + actualBoundingBoxDescent,
  }
}

interface Ink {
  left: number
  right: number
  top: number
  bottom: number
}

/** The text of a panel that is cut, outside it or under other text. */
function faults(panel: Element): string[] {
  const found: string[] = []
  const seen: { node: Node; text: string; ink: Ink }[] = []
  const texts = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT)
  for (let node; (node = texts.nextNode()); ) {
    const el = node.parentElement!
    // The words of a plot are one box each, however many nodes they are.
    const drawn = el.closest('svg') !== null
    if (!node.textContent!.trim() || (drawn && node !== el.firstChild) || isExempt(el)) continue
    const text = drawn ? el.textContent! : node.textContent!
    const range = document.createRange()
    range.selectNodeContents(node)
    for (const line of drawn ? [el.getBoundingClientRect()] : range.getClientRects()) {
      if (isOutOfSight(el, line)) continue
      const ink = inkOf(text, el, line)
      for (let at: Element | null = el; at && at !== panel.parentElement; at = at.parentElement) {
        const { overflowX, overflowY, display, textOverflow } = getComputedStyle(at)
        if ((overflowX === 'visible' && overflowY === 'visible') || display === 'inline') continue
        const box = at.getBoundingClientRect()
        // The least that is too long turns the end of a line into dots.
        const slack = textOverflow === 'ellipsis' ? 0.05 : 0.5
        const over = Math.max(ink.right - box.right, box.left - ink.left)
        const above = Math.max(ink.bottom - box.bottom, box.top - ink.top)
        if (over > slack || above > 0.5) {
          const what = at === panel ? 'outside the panel' : `cut by <${at.tagName.toLowerCase()}>`
          found.push(`"${text}" ${what} by ${Math.max(over, above).toFixed(1)} px`)
        }
        ink.left = Math.max(ink.left, box.left)
        ink.right = Math.min(ink.right, box.right)
        ink.top = Math.max(ink.top, box.top)
        ink.bottom = Math.min(ink.bottom, box.bottom)
      }
      const under = seen.find(
        ({ node: other, ink: its }) =>
          other !== node &&
          Math.min(ink.right, its.right) - Math.max(ink.left, its.left) > 1 &&
          Math.min(ink.bottom, its.bottom) - Math.max(ink.top, its.top) > 1,
      )
      if (under) found.push(`"${text}" over "${under.text}"`)
      seen.push({ node, text, ink })
    }
  }
  return found
}

/** All parts of a text are there on hover. */
function isOnHover(el: Element): boolean {
  const all = el.closest('[title]')?.getAttribute('title') ?? ''
  return el.textContent!.split(',').every((part) => all.includes(part.trim()))
}

/** What may be cut: nothing but these, which have all of it on hover. */
function isExempt(el: Element): boolean {
  if (el.closest('.sr-only, option')) return true
  // The name of what a panel is read from, which ends in dots.
  if (el.closest('[data-panel-header] p .truncate')) return isOnHover(el)
  // The name or the id of a model, but not the words where there is none.
  if (el.closest('td .truncate, td .line-clamp-3, p.font-bold, .select-all')) {
    return !/^(No model|Model name)/.test(el.textContent!) && isOnHover(el)
  }
  // A title in a panel one column wide. DESIGN.md promises it whole from two.
  return el.matches('h3') && el.closest('section')!.clientWidth < NARROW_PX && isOnHover(el)
}

/** What may be out of sight, always as a whole line. */
function isOutOfSight(el: Element, line: DOMRect): boolean {
  // The label of a minute off the plot.
  if (line.right < -5000) return true
  const below = (what: string) => {
    const box = el.closest(what)?.getBoundingClientRect()
    return box !== undefined && line.top >= box.bottom - 1
  }
  // The rows of a list and the facts of an engine, which are scrolled to.
  if (below('[role="group"], [data-panel-header] + div > .overflow-y-auto')) return true
  // The lines before the newest of a log.
  const log = el.closest('[aria-label="Log lines"]')?.getBoundingClientRect()
  if (log && line.bottom <= log.top + 1) return true
  // The end of a state's sentence, and the last totals under a plot.
  if (below('.flex-wrap')) return isOnHover(el)
  // The "now" of "no reading now", where there is room for "no reading".
  if (!/^no reading (now|yet)$/i.test(el.textContent!)) return false
  const whole = document.createRange()
  whole.setStart(el.firstChild!, 0)
  whole.setEnd(el.firstChild!, 'no reading'.length)
  const { bottom } = el.getBoundingClientRect()
  return line.top >= bottom - 1 && whole.getBoundingClientRect().bottom <= bottom + 1
}

/** The lists that have no room for even one of their rows. */
function emptyLists(panel: Element): string[] {
  return [...panel.querySelectorAll('[role="group"]')]
    .filter((list) => {
      const [first] = list.querySelectorAll('tbody > tr, :scope > :is(div, p)')
      const shown = list.getBoundingClientRect().height - (list.querySelector('thead')?.clientHeight ?? 0)
      return first && shown < Math.min(16, first.clientHeight)
    })
    .map((list) => `no room for a row of "${list.ariaLabel}"`)
}

/** The box of w x h cells on a screen: the page's margins, its header, the gaps. */
const sizeOf = (screen: readonly [number, number], w: number, h: number) => ({
  width: ((screen[0] - 10) / 12) * w - 6,
  height: ((screen[1] - 58) / 8) * h - 6,
})

const SCREENS = [
  [1280, 800],
  [1920, 1080],
] as const
const EVERY = import.meta.env.VITE_EVERY_SIZE
const CELLS: [number, number][] = EVERY
  ? [1, 2, 3, 4, 6, 12].flatMap((w) => [1, 2, 3, 4, 6].map((h): [number, number] => [w, h]))
  : [[2, 1], [2, 2], [2, 3], [3, 2], [3, 3], [6, 3]]

describe('the text of a panel', () => {
  it.each(SCREENS.flatMap((screen) => CELLS.map(([w, h]) => [w, h, ...screen] as const)))(
    'is whole in every type and form, %i x %i cells at %i x %i',
    async (w, h, ...screen) => {
      const { width, height } = sizeOf(screen, w, h)
      const all: string[] = []
      for (const [state, moment] of Object.entries(MOMENTS)) {
        const { container, unmount } = await showAll(moment, width, height)
        for (const box of container.querySelectorAll<HTMLElement>('[data-case]')) {
          const found = faults(box.firstElementChild!)
          if (found.length > 0) all.push(`${box.dataset.case}, ${state}: ${found.join('; ')}`)
        }
        unmount()
      }
      if (EVERY) console.log(all.map((one) => `FAULT ${screen[0]} ${w}x${h} ${one}`).join('\n'))
      expect(all).toEqual([])
    },
    60_000,
  )
})

const NOW = 1_798_326_000_000
const [BUSY] = snapshotOf(NOW, MOMENTS.warning).engines
const [WAITING] = snapshotOf(NOW, MOMENTS.waiting).engines

let port = 8000
const engine = (of: Partial<EngineSnapshot>, base = BUSY): EngineSnapshot => ({
  ...base,
  endpoint: `http://localhost:${port++}`,
  ...of,
})
const NAMED = {
  name: 'nvidia/Llama-3.3-Nemotron-Super-49B-v1.5-FP8-Instruct',
  served_name: 'nvidia/Llama-3.3-Nemotron-Super-49B-v1.5-FP8-Instruct',
  official_name: 'Llama-3.3-Nemotron-Super-49B-v1.5',
  parameter_size: '1000.5B params',
  precision: 'bfloat16',
  quantization: 'compressed-tensors',
  tensor_type: 'BF16, F8_E4M3',
  model_type: 'nemotron_h_moe',
  pipeline_tag: 'image-text-to-text',
  hf_org: 'nvidia',
  avatar_url: null,
}
const REFUSED = { type: 'Error', message: 'error sending request for url (http://localhost:8000/health): client error (Connect): tcp connect error: Connection refused (os error 111)' } as const
const SPLIT = { ...HF_QWEN, name: 'hf.co/Qwen/Qwen3-Coder-480B-A35B-GGUF:Q4_K_M', official_name: 'Qwen3-Coder-480B-A35B', parameter_size: '480.2B', size_bytes: 999.9 * GB, vram_bytes: 888.8 * GB, context_length: 1_048_576, avatar_url: null }
/** Holds nothing, one model, and more than there is room for. */
const LOADED = [[], [SPLIT], Array.from({ length: 9 }, (_, i) => (i % 2 ? SPLIT : TINYLLAMA)).map((model, i) => ({ ...model, name: `${i}/${model.name}` }))]

const GPU_EVENTS = [
  ['thermal', 'Thermal throttling active'],
  ['throttle', 'Hardware slowdown engaged'],
  ['power_brake', 'Power brake engaged'],
  ['throttle', 'Software power cap limiting clocks'],
  ['thermal', 'Simulated thermal throttling (GPU 0)'],
]
const events = (count: number) =>
  Array.from({ length: count }, (_, i) => {
    const [event_type, detail] = GPU_EVENTS[i % GPU_EVENTS.length]
    return { timestamp_ms: NOW - 299_000 + i, gpu_index: 0, event_type, detail }
  })
const requests = (count: number, ms: number) =>
  Array.from({ length: count }, (_, i) => ({
    start_ms: NOW - ms - i,
    end_ms: NOW - i,
    ttft_ms: ms,
    tokens_per_sec: 999_999,
  })) as EngineSnapshot['recent_requests']

interface Listed {
  type: PanelType
  engines?: EngineSnapshot[]
  gpu_events?: ReturnType<typeof events>
  binding?: PanelBinding
  /** The page shows all models at once. */
  all?: true
  /** What becomes of its log, and what the operator does with that. */
  log?: (socket: MockWebSocket) => void
  handle?: (panel: HTMLElement) => void
}

const LINES = [
  'INFO 12-27 01:33:45 [loggers.py:127] Engine 000: Avg prompt throughput: 999999.9 tokens/s, Running: 9999 reqs',
  `ERROR ${'/usr/local/lib/python3.12/site-packages'.repeat(6)}`,
]
/** A log with as many lines as it keeps, sent as few frames as there can be. */
const filled = (socket: MockWebSocket, lines = LINES.length) => {
  socket.connect()
  for (let i = 0; i < lines; i++) socket.receive(LINES[i % LINES.length])
}
const filter = (panel: HTMLElement, value: string) => {
  const box = within(panel).queryByRole('searchbox')
  if (box) fireEvent.change(box, { target: { value } })
}
const press = (panel: HTMLElement, name: string) => {
  const button = within(panel).queryByRole('button', { name })
  if (button) fireEvent.click(button)
}

/** Every state of the panels that are not drawn from a description. */
const LISTS: Record<string, Listed> = {
  'all engines, busy': { type: 'engines-overview', engines: [engine({ model: NAMED }), engine({}), engine({ engine_type: 'TensorRtLlm' })] },
  'all engines, before the first request': { type: 'engines-overview', engines: [engine({ model: NAMED }, WAITING), engine({}, WAITING)] },
  'all engines, between two requests': {
    type: 'engines-overview',
    engines: [engine({ model: NAMED }), engine({ metrics: { ...WAITING.metrics!, tokens_per_sec: 0 } })],
  },
  'all engines, some silent': {
    type: 'engines-overview',
    engines: [
      engine({ metric_groups: LLAMA_CPP_GROUPS }),
      engine({ metrics: { ...WAITING.metrics!, active_requests: null, queued_requests: null } as never }),
      engine({ metrics: null, metrics_off: '--metrics' }),
      engine({ status: REFUSED }),
      engine({ status: { type: 'Stopped' } }),
      engine({ status: { type: 'Loading' }, model: null }),
      ollamaEngine(LOADED[2]),
    ],
  },
  'one engine of all': { type: 'engines-overview', engines: [engine({ metric_groups: LLAMA_CPP_GROUPS, model: null }, WAITING)] },
  'no engine of all': { type: 'engines-overview', engines: [] },
  'an engine': { type: 'engine-status', engines: [engine({ model: NAMED, deployment_mode: 'Docker', gpu_indexes: [0, 1, 2, 3, 4, 5, 6, 7] })] },
  'an engine that does not answer': { type: 'engine-status', engines: [engine({ model: NAMED, status: REFUSED })] },
  'an engine that loads': { type: 'engine-status', engines: [engine({ model: null, status: { type: 'Loading' } })] },
  'an engine that refuses its name': { type: 'engine-status', engines: [engine({ model: null, model_metadata_error: 'AuthRequired' })] },
  'an engine named by its launch': { type: 'engine-status', engines: [engine({ model: NAMED, model_metadata_error: 'AuthRequired' })] },
  'an engine without a model': { type: 'engine-status', engines: [ollamaEngine(LOADED[0])] },
  'an engine with a model': { type: 'engine-status', engines: [ollamaEngine(LOADED[1])] },
  'an engine with many models': { type: 'engine-status', engines: [ollamaEngine(LOADED[2])] },
  'the engine of all models': { type: 'engine-status', all: true },
  'an engine that is gone': { type: 'engine-status', binding: { kind: 'engine', endpoint: 'http://192.168.100.100:18000' } },
  'an event': { type: 'gpu-events', gpu_events: events(1) },
  'many events': { type: 'gpu-events', gpu_events: events(20) },
  'no event': { type: 'gpu-events' },
  'events of a GPU that is gone': { type: 'gpu-events', binding: { kind: 'gpu', index: 7 } },
  'a request': { type: 'inference-timeline', engines: [engine({ recent_requests: requests(1, 90) })] },
  'many requests': { type: 'inference-timeline', engines: [engine({ recent_requests: requests(200, 3_599_000) })] },
  'no request': { type: 'inference-timeline' },
  'requests of all models': {
    type: 'inference-timeline',
    all: true,
    engines: [engine({ recent_requests: requests(9, 3_599_000) }), engine({ status: REFUSED })],
  },
  'a log': { type: 'logs', log: (socket) => filled(socket) },
  'a log of one of many': { type: 'logs', engines: [engine({ model: NAMED }), engine({})], log: (socket) => filled(socket) },
  'a filtered log': {
    type: 'logs',
    log: (socket) => filled(socket, LINE_LIMIT),
    handle: (panel) => {
      filter(panel, 'e')
      const lines = within(panel).getByRole('group')
      lines.scrollTop = 0
      fireEvent.scroll(lines)
    },
  },
  'a log with lines left out': {
    type: 'logs',
    log: (socket) => filled(socket),
    handle: (panel) => {
      filter(panel, 'x'.repeat(60))
      press(panel, 'Pause')
    },
  },
  'a log with lines hidden': {
    type: 'logs',
    log: (socket) => filled(socket),
    handle: (panel) => {
      filter(panel, 'INFO')
      press(panel, 'Hide matches')
    },
  },
  'a log that was lost': {
    type: 'logs',
    log: (socket) => {
      filled(socket)
      socket.close()
    },
  },
  'a log lost before a line': {
    type: 'logs',
    log: (socket) => {
      socket.connect()
      socket.close()
    },
  },
  'a log without a line': { type: 'logs', log: (socket) => socket.connect() },
  'no log': { type: 'logs', log: (socket) => socket.close() },
  'a log of all models': { type: 'logs', all: true },
}

function Feed({ snapshots }: { snapshots: MetricsSnapshot[] }) {
  const store = useMetricsStore()
  useEffect(() => store.backfill(snapshots), [store, snapshots])
  return null
}

async function showLists(width: number, height: number) {
  const view = render(
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {Object.entries(LISTS).map(([name, { type, engines = [engine({})], gpu_events = [], binding = FOLLOW, all }]) => (
        <div key={name} data-case={name} style={{ width, height }}>
          <MetricsStoreProvider>
            <Feed snapshots={[{ ...snapshotOf(NOW, MOMENTS.warning), engines, gpu_events }]} />
            <PageSelectionContext.Provider
              value={{
                chosen: all ? { engineTarget: { kind: 'all' } } : {},
                selectGpu: () => {},
                selectEngine: () => {},
              }}
            >
              <LogStreamProvider>
                <GridPanel
                  panel={{
                    id: name,
                    type,
                    geometry: { x: 0, y: 0, w: 1, h: 1 },
                    binding,
                    window: DEFAULT_TIME_WINDOW,
                  }}
                />
              </LogStreamProvider>
            </PageSelectionContext.Provider>
          </MetricsStoreProvider>
        </div>
      ))}
    </div>,
  )
  const settled = () =>
    act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await settled()
  const sockets = MockWebSocket.instances.values()
  for (const [name, { log, handle }] of Object.entries(LISTS)) {
    if (log) act(() => log(sockets.next().value!))
    handle?.(view.container.querySelector<HTMLElement>(`[data-case="${name}"]`)!)
  }
  await settled()
  return view
}

describe('the text of a panel that lists things', () => {
  const desktop = { width: window.innerWidth, height: window.innerHeight }
  const realWebSocket = globalThis.WebSocket
  beforeEach(() => {
    substituteWebSocket()
    MockWebSocket.instances = []
  })
  afterEach(async () => {
    globalThis.WebSocket = realWebSocket
    await browserPage.viewport(desktop.width, desktop.height)
  })

  const LIST_CELLS: [number, number][] = EVERY ? CELLS : [[2, 1], [2, 2], [2, 3], [3, 2], [3, 3], [4, 3], [6, 2], [6, 4], [12, 1]]
  /** A phone's panels are as wide as it is, in three heights. */
  const PHONES = [390, 360, 320].flatMap((width) =>
    [116, 220, 300].map((height) => [`${width} wide phone, ${height} high`, width, 844, width - 16, height] as const),
  )
  const DESKTOPS = SCREENS.flatMap((screen) =>
    LIST_CELLS.map(([w, h]) => {
      const { width, height } = sizeOf(screen, w, h)
      return [`${w} x ${h} cells at ${screen.join(' x ')}`, ...screen, width, height] as const
    }),
  )

  it.each([...DESKTOPS, ...PHONES])(
    'is whole in every state: %s',
    async (at, screenWidth, screenHeight, width, height) => {
      await browserPage.viewport(screenWidth, screenHeight)
      const { container } = await showLists(width, height)
      const all = [...container.querySelectorAll<HTMLElement>('[data-case]')].flatMap((box) => {
        const found = [...faults(box.firstElementChild!), ...emptyLists(box)]
        return found.length > 0 ? [`${box.dataset.case}: ${found.join('; ')}`] : []
      })
      if (EVERY) console.log(all.map((one) => `FAULT ${at} ${one}`).join('\n'))
      expect(all).toEqual([])
    },
    60_000,
  )
})
