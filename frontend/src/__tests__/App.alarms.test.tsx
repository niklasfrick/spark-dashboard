import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import { configurationResponse, serveConfiguration } from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { ollamaEngine } from '../test/ollama'
import { snapshotAt } from '../test/snapshot'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { stubWindowWidth } from '../test/windowWidth'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import type { EngineMetrics, EngineSnapshot, GpuMetrics, MetricsSnapshot } from '../types/metrics'

// The values outside their limits, in the header, off the same snapshots the
// panels below it read.
substituteWebSocket()

vi.mock('@/components/charts/TrendPlot', () => import('@/test/trendPlot'))

const GEOMETRY = { x: 0, y: 0, w: 6, h: 4 }
const temperature = { id: 'temp', type: 'gpu-temperature', geometry: GEOMETRY }
const cpu = { id: 'cpu', type: 'cpu-utilization', geometry: GEOMETRY }
const memory = { id: 'memory', type: 'memory', geometry: GEOMETRY }
const onGpu = (index: number, id = `temp-${index}`) => ({
  ...temperature,
  id,
  binding: { kind: 'gpu', index },
})

interface Values {
  temp?: number
  cpu?: number
  used?: number
  /** The temperature of a second GPU. */
  other?: number
}

function snapshot(ts: number, { temp = 40, cpu = 25, used = 64, other }: Values): MetricsSnapshot {
  const base = snapshotAt(ts)
  const gpu: GpuMetrics = { ...base.gpu, temperature_celsius: temp }
  return {
    ...base,
    gpu,
    ...(other !== undefined && {
      gpus: [gpu, { ...gpu, index: 1, name: 'GPU 1', temperature_celsius: other }],
    }),
    cpu: { ...base.cpu, aggregate_percent: cpu },
    memory: { ...base.memory, used_bytes: used },
  }
}

let ts = 0
/** The values for `seconds`, which is long enough to count from two on. */
function receive(values: Values, seconds = 2.5) {
  act(() => {
    for (let i = 0; i <= seconds * 2; i++) {
      ts += 500
      MockWebSocket.instances.at(-1)!.receive(JSON.stringify(snapshot(ts, values)))
    }
  })
}

async function openPage(panels: unknown[]) {
  const fetchMock = serveConfiguration({
    document: JSON.stringify({
      version: DASHBOARD_SCHEMA_VERSION,
      pages: [{ id: 'watch', name: 'Watch', panels }],
    }),
  })
  window.history.replaceState(null, '', '/pages/watch')
  render(<App />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
  act(() => MockWebSocket.instances.at(-1)!.connect())
}

/** What the header lists, in its order. */
const alarms = () =>
  screen
    .queryAllByTitle(/^Go to /)
    .map((button) => button.textContent!.trim())
const editLayout = () => userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
  ts = 1000
})
afterEach(() => vi.unstubAllGlobals())

describe('the values outside their limits', () => {
  it('are listed worst first, and leave when they are back', async () => {
    await openPage([temperature, cpu, memory])
    receive({ temp: 75, cpu: 97 })
    expect(alarms()).toEqual(['CPU utilization 97 %', 'GPU temperature 75 °C'])

    receive({ temp: 76 })
    expect(alarms()).toEqual(['GPU temperature 76 °C'])

    receive({})
    expect(alarms()).toEqual([])
    expect(screen.getByText('No limit exceeded')).toBeInTheDocument()
  })

  it('are only claimed to be none once there are values', async () => {
    await openPage([temperature])
    expect(screen.queryByText('No limit exceeded')).toBeNull()
    receive({})
    expect(screen.getByText('No limit exceeded')).toBeInTheDocument()
  })

  it('leave out a spike too short to count, as the panel does', async () => {
    await openPage([temperature])
    receive({ temp: 75 }, 1)
    expect(alarms()).toEqual([])
  })

  it('name a panel by its own title', async () => {
    await openPage([{ ...temperature, title: 'Rack 4' }])
    receive({ temp: 75 })
    expect(alarms()).toEqual(['Rack 4 75 °C'])
  })

  it('name one value once, however many panels show it', async () => {
    await openPage([temperature, { ...temperature, id: 'again' }])
    receive({ temp: 75 })
    expect(alarms()).toEqual(['GPU temperature 75 °C'])
  })

  it('say whose they are where two targets are outside the same limit', async () => {
    await openPage([onGpu(0), onGpu(1), onGpu(1, 'again')])
    receive({ temp: 75, other: 76 })
    expect(alarms()).toEqual(['GPU temperature, GPU 0 75 °C', 'GPU temperature, GPU 1 76 °C'])

    receive({ temp: 40, other: 76 })
    expect(alarms()).toEqual(['GPU temperature 76 °C'])
  })

  it('leave out the memory a unified host keeps for its model', async () => {
    await openPage([memory])
    receive({ used: 0.86 * 128 })
    expect(alarms()).toEqual([])

    receive({ used: 0.91 * 128 })
    expect(alarms()).toHaveLength(1)
  })

  it('leave out a series the panel does not show', async () => {
    await openPage([{ ...memory, series: ['gpu'] }])
    receive({ used: 127 })
    expect(alarms()).toEqual([])
  })

  it('are nothing to go by once the connection is lost', async () => {
    await openPage([temperature])
    receive({ temp: 75 })
    act(() => MockWebSocket.instances.at(-1)!.onclose?.(new CloseEvent('close')))
    expect(alarms()).toEqual([])
    expect(screen.getByRole('alert')).toHaveTextContent('Connection lost')
  })
})

describe('an engine’s values outside their limits', () => {
  /** A vLLM that serves one model and reports its cache and its TTFT. */
  const engine = (kvCache: number, ttftGoodput: number): EngineSnapshot =>
    ollamaEngine([], {
      engine_type: 'Vllm',
      endpoint: 'http://localhost:8000',
      model: { name: 'org/model' } as EngineSnapshot['model'],
      metric_groups: ['KvCache', 'TtftPercentiles', 'TtftTail'],
      metrics: {
        kv_cache_percent: kvCache,
        ttft_goodput_pct: ttftGoodput,
        ttft_buckets: null,
      } as EngineMetrics,
    })
  const receiveEngine = (...engines: EngineSnapshot[]) =>
    act(() => {
      for (let i = 0; i < 6; i++) {
        ts += 500
        MockWebSocket.instances.at(-1)!.receive(JSON.stringify({ ...snapshot(ts, {}), engines }))
      }
    })
  const cache = { id: 'cache', type: 'engine-cache', geometry: GEOMETRY, series: ['kv'] }
  const goodput = { id: 'slo', type: 'engine-slo-goodput', geometry: GEOMETRY }

  it('are its cache by name, and never its goodput, which counts back for weeks', async () => {
    await openPage([cache, goodput])
    receiveEngine(engine(75, 85))
    expect(alarms()).toEqual(['KV cache 75 %'])

    const panel = screen.getByRole('region', { name: 'SLO goodput' })
    expect(panel).toHaveTextContent('Combined is below 90 %')
    expect(panel.querySelector('[data-state], [data-critical]')).toBeNull()

    receiveEngine(engine(40, 99.5))
    expect(alarms()).toEqual([])
    expect(panel).not.toHaveTextContent('is below')
  })
})

describe('while the page rotates through its engines', () => {
  const ALPHA = 'http://localhost:8000'
  const BETA = 'http://localhost:8001'
  const engine = (endpoint: string, kvCache: number): EngineSnapshot =>
    ollamaEngine([], {
      engine_type: 'Vllm',
      endpoint,
      model: { name: 'org/model' } as EngineSnapshot['model'],
      metric_groups: ['KvCache'],
      metrics: { kv_cache_percent: kvCache } as EngineMetrics,
    })
  const receiveEngines = (alpha: number, beta: number) =>
    act(() => {
      for (let i = 0; i < 6; i++) {
        ts += 500
        const engines = [engine(ALPHA, alpha), engine(BETA, beta)]
        MockWebSocket.instances.at(-1)!.receive(JSON.stringify({ ...snapshot(ts, {}), engines }))
      }
    })
  const step = () => act(() => void vi.advanceTimersByTime(3000))
  const panel = () => screen.getByRole('region', { name: 'KV cache' })
  const said = () => screen.getByText(/critical\.|No limit exceeded/).textContent
  const cache = {
    id: 'cache',
    type: 'engine-cache',
    title: 'KV cache',
    geometry: GEOMETRY,
    series: ['kv'],
  }

  beforeEach(async () => {
    window.localStorage.setItem('spark-dashboard:engine-rotation', '3000')
    await openPage([cache])
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    window.localStorage.clear()
  })

  it('holds an engine’s alarm on every step, and says so once', () => {
    receiveEngines(20, 96)
    const steps = [0, 1, 2, 3].map((at) => {
      if (at > 0) step()
      return { shows: panel().textContent!.match(/localhost:\d{4}|All models/)![0], alarms: alarms(), said: said() }
    })
    expect(steps.map(({ shows }) => shows)).toEqual([
      'localhost:8000',
      'localhost:8001',
      'All models',
      'localhost:8000',
    ])
    for (const { alarms, said } of steps) {
      expect(alarms).toEqual(['KV cache, vLLM localhost:8001 96 %'])
      expect(said).toBe('KV cache, vLLM localhost:8001 critical.')
    }

    receiveEngines(20, 30)
    act(() => void vi.advanceTimersByTime(2000))
    expect(alarms()).toEqual([])
  })

  it('goes to the panel at the engine it is about', () => {
    receiveEngines(20, 96)
    expect(panel()).toHaveTextContent('localhost:8000')
    fireEvent.click(screen.getByRole('button', { name: /^KV cache, vLLM localhost:8001/ }))
    expect(panel()).toHaveTextContent('localhost:8001')
    expect(panel()).toHaveFocus()
  })
})

describe('an alarm', () => {
  it('goes to its panel, which has the focus until it is left', async () => {
    await openPage([cpu, temperature])
    receive({ temp: 75 })
    const frame = screen.getByRole('region', { name: 'GPU temperature' })
    const scrolled = vi.spyOn(frame, 'scrollIntoView')

    await userEvent.click(screen.getByRole('button', { name: /GPU temperature/ }))
    expect(frame).toHaveFocus()
    expect(scrolled).toHaveBeenCalled()

    act(() => frame.blur())
    expect(frame).not.toHaveAttribute('tabindex')
  })
})

describe('while the page is edited', () => {
  it('stays live over panels that are paused', async () => {
    await openPage([temperature])
    receive({ temp: 75 })
    await editLayout()
    expect(alarms()).toEqual(['GPU temperature 75 °C'])

    receive({ temp: 90 })
    expect(alarms()).toEqual(['GPU temperature 90 °C'])
    expect(screen.getByRole('region', { name: 'GPU temperature' })).toHaveTextContent('75')
  })

  it('is on a phone below the edit bar, which stays at the top and has to stay low', async () => {
    stubWindowWidth(390)
    await openPage([temperature])
    receive({ temp: 75 })
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    await editLayout()
    expect(alarms()).toEqual(['GPU temperature 75 °C'])
    expect(within(screen.getByRole('banner')).queryByTitle(/^Go to /)).toBeNull()
  })

  it('drops the value of a panel that is taken off', async () => {
    await openPage([temperature, cpu])
    receive({ temp: 75 })
    await editLayout()
    await userEvent.click(screen.getByRole('button', { name: 'Remove GPU temperature' }))
    expect(alarms()).toEqual([])
  })
})
