import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  configurationRequests,
  serveConfiguration,
  serveNothing,
  type FetchMock,
} from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { ALIAS, OTHER_ALIAS, publicEngine, publicSnapshot } from '../test/publicFeed'
import { renderSite } from '../test/renderSite'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { stubWindowWidth } from '../test/windowWidth'
import { PANEL_TYPES } from '../lib/dashboard/panels'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import type { EngineSnapshot, MetricsSnapshot } from '../types/metrics'

// What a visitor of the public address sees and can do, through the application
// seam. That address serves one document and one feed and refuses the rest, so
// a request for anything else is a fault here too.
substituteWebSocket()

vi.mock('@/components/charts/TrendPlot', () => import('@/test/trendPlot'))

function panel(id: string, type: string, x: number, binding?: unknown) {
  return { id, type, geometry: { x, y: 0, w: 3, h: 3 }, ...(binding ? { binding } : {}) }
}

function storedDocument(...panels: unknown[]): string {
  return JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [
      { id: 'watch', name: 'Watch', panels },
      { id: 'wall', name: 'Wall Display', panels: [panel('mem', 'memory', 0)] },
    ],
  })
}

const PANELS = [
  panel('temp', 'gpu-temperature', 0),
  panel('latency', 'engine-latency', 3),
  panel('requests', 'engine-requests', 6),
  panel('goodput', 'engine-slo-goodput', 9),
]

const open = (fetchMock: FetchMock, pathname = '/') => renderSite('public', pathname, fetchMock)

function receive(...snapshots: MetricsSnapshot[]) {
  act(() => {
    const [socket] = MockWebSocket.instances
    socket.connect()
    for (const snapshot of snapshots) socket.receive(JSON.stringify(snapshot))
  })
}

/** What everything of this role is called, in the order of the page. */
function names(role: string, inside: HTMLElement = document.body): string[] {
  return within(inside)
    .queryAllByRole(role)
    .map((element) => element.getAttribute('aria-label') ?? element.textContent)
}

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('the public address', () => {
  it('shows the pages, the panels, the alarms and the status', async () => {
    await open(serveConfiguration({ document: storedDocument(...PANELS) }))
    receive(
      publicSnapshot([publicEngine()], { celsius: 92 }),
      publicSnapshot([publicEngine()], { celsius: 92, seconds: 4 }),
    )

    expect(names('link')).toEqual(['Watch', 'Wall Display'])
    expect(names('region')).toEqual(['GPU temperature', 'Latency', 'Requests', 'SLO goodput'])
    expect(names('button')).toContainEqual(expect.stringMatching(/^GPU temperature.*92/))
    expect(names('button')).toContainEqual(expect.stringMatching(/^Status: critical/))
  })

  it('has the settings of the visitor’s own browser, and no other control', async () => {
    await open(serveConfiguration({ document: storedDocument(...PANELS) }))
    receive(publicSnapshot([publicEngine(), publicEngine(OTHER_ALIAS)]))

    // All of them, so that one added later has to be thought of here.
    expect(names('combobox')).toEqual(['Engine rotation', 'Statistic display mode'])
    expect(names('button')).toEqual([
      'Night theme',
      'Status: no limit exceeded',
      expect.stringMatching(/^Retained since /),
      'Edit SLO thresholds',
    ])
  })

  it('has the same in the menu of a phone', async () => {
    stubWindowWidth(390)
    await open(serveConfiguration({ document: storedDocument(...PANELS) }))
    receive(publicSnapshot([publicEngine()]))
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))

    const header = screen.getByRole('banner')
    expect(names('link', header)).toEqual(['Watch', 'Wall Display'])
    expect(names('button', header)).toEqual([
      'Close menu',
      'Night theme',
      'Status: no limit exceeded',
    ])
  })

  it('writes nothing and asks for nothing but its document and its feed, whatever is pressed', async () => {
    const fetchMock = serveConfiguration({ document: storedDocument(...PANELS) })
    await open(fetchMock)
    receive(publicSnapshot([publicEngine(), publicEngine(OTHER_ALIAS)]))

    for (const control of screen.getAllByRole('button')) {
      await userEvent.click(control)
      for (const dialog of screen.queryAllByRole('dialog')) {
        for (const button of within(dialog).queryAllByRole('button')) await userEvent.click(button)
      }
    }
    await userEvent.click(screen.getByRole('link', { name: 'Wall Display' }))

    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument()
    expect(configurationRequests(fetchMock)).toEqual(['GET /api/dashboard'])
    expect(MockWebSocket.instances.map(({ url }) => new URL(url).pathname)).toEqual(['/ws'])
  })

  it('says since when the retained figures count, without a way to reset them', async () => {
    await open(serveConfiguration({ document: storedDocument(...PANELS) }))
    receive(publicSnapshot([publicEngine()]))

    await userEvent.click(screen.getByRole('button', { name: /^Retained since / }))

    const dialog = screen.getByRole('dialog', { name: 'Retained figures' })
    expect(dialog).toHaveTextContent(/^Counting since .* of Qwen\/Qwen3-8B count from then/)
    expect(within(dialog).queryByRole('button')).not.toBeInTheDocument()
  })

  it.each([
    ['is gone', 'deleted'],
    ['no address can name', '50%'],
  ])('leads back from a page that %s', async (_why, id) => {
    await open(serveConfiguration({ document: storedDocument(...PANELS) }), `/pages/${id}`)

    expect(
      screen.getByText(`This dashboard has no page “${id}”. It may have been deleted.`),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to the dashboard' })).toHaveAttribute('href', '/')
  })
})

describe('what the public address says to a visitor', () => {
  it.each([
    ['cannot be read', () => serveConfiguration({ getStatus: 500 })],
    ['is damaged', () => serveConfiguration({ document: '{ not a dashboard }' })],
    [
      'is from a newer build',
      () =>
        serveConfiguration({
          document: JSON.stringify({ version: DASHBOARD_SCHEMA_VERSION + 1, pages: [] }),
        }),
    ],
    ['does not arrive', () => serveNothing()],
  ])('says plainly that a dashboard that %s cannot be shown', async (_why, serve) => {
    await open(serve())

    expect(screen.getByRole('main')).toHaveTextContent(
      /^This dashboard cannot be shownIt could not be loaded. Reload the page to try again.$/,
    )
    // Not even the preset, which may show what the operator left out.
    expect(screen.queryByRole('region')).not.toBeInTheDocument()
  })

  it('shows the default dashboard while none is stored, without logs', async () => {
    await open(serveConfiguration({ document: null }))
    receive(publicSnapshot([publicEngine()]))

    expect(names('region')).toContain('Decode throughput')
    expect(names('region')).not.toContain('Logs')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('says nothing about adding panels to an empty page', async () => {
    await open(serveConfiguration({ document: storedDocument() }))

    expect(screen.getByRole('main')).toHaveTextContent(/^This page has no panels.$/)
    expect(within(screen.getByRole('main')).queryByRole('button')).not.toBeInTheDocument()
  })

  it.each<[string, EngineSnapshot, string]>([
    [
      'an engine with its metrics off',
      publicEngine(ALIAS, { metrics_off: '--metrics' }),
      'vLLM is running with metrics off.',
    ],
    [
      'an engine that wants a key',
      publicEngine(ALIAS, { metrics_error: 'AuthRequired' }),
      'vLLM does not share its metrics.',
    ],
    ['an engine that is gone', publicEngine(OTHER_ALIAS), 'This panel’s engine is not on this host.'],
  ])('gives the reason for %s, and no advice', async (_what, engine, sentence) => {
    const pin = { kind: 'engine', endpoint: ALIAS }
    await open(serveConfiguration({ document: storedDocument(panel('p', 'engine-requests', 0, pin)) }))
    receive(publicSnapshot([engine]))

    expect(screen.getByText(sentence)).toBeInTheDocument()
  })

  it('does not ask a visitor for the key of an engine that keeps its model to itself', async () => {
    const panels = [panel('engine', 'engine-status', 0), panel('requests', 'engine-requests', 3)]
    await open(serveConfiguration({ document: storedDocument(...panels) }))
    const secretive = { model_metadata_error: 'AuthRequired' } as const
    receive(publicSnapshot([publicEngine(ALIAS, secretive), publicEngine(OTHER_ALIAS)]))

    expect(screen.getByText('The engine does not say which model it serves.')).toBeInTheDocument()
    expect(document.body.innerHTML).not.toMatch(/API key|configure/i)
  })

  it('opens no log stream for a log panel somebody wrote into the document', async () => {
    await open(serveConfiguration({ document: storedDocument(panel('logs', 'logs', 0)) }))
    receive(publicSnapshot([publicEngine()]))

    expect(screen.getByText('The public dashboard shows no engine logs.')).toBeInTheDocument()
    expect(MockWebSocket.instances).toHaveLength(1)
  })
})

describe('how the public address names an engine', () => {
  const EVERY_TYPE = Object.keys(PANEL_TYPES).map((type, index) => panel(type, type, index % 4 * 3))
  const gemma = { ...publicEngine().model!, name: 'google/gemma-3-27b' }

  it('is by model and type, in every panel, tooltip and label there is', async () => {
    await open(serveConfiguration({ document: storedDocument(...EVERY_TYPE) }))
    receive(publicSnapshot([publicEngine(), publicEngine(OTHER_ALIAS, { model: gemma })]))

    expect(screen.getByRole('region', { name: 'Latency' })).toHaveTextContent('Qwen3-8B, vLLM')
    expect(document.body.innerHTML).not.toMatch(/engine-[0-9a-f]{8}/)
  })

  it('is by the alias too beside another engine with the same type and model', async () => {
    await open(serveConfiguration({ document: storedDocument(...EVERY_TYPE) }))
    receive(publicSnapshot([publicEngine(), publicEngine(OTHER_ALIAS)]))

    expect(screen.getByRole('region', { name: 'Latency' })).toHaveTextContent(
      `Qwen3-8B, vLLM ${ALIAS}`,
    )
    expect(screen.getByRole('region', { name: 'All engines' }).innerHTML).toContain(OTHER_ALIAS)
  })

  it('has the model in an alarm that a panel of each of two engines raises', async () => {
    const pinned = (endpoint: string, x: number) =>
      panel(endpoint, 'engine-cache', x, { kind: 'engine', endpoint })
    await open(
      serveConfiguration({ document: storedDocument(pinned(ALIAS, 0), pinned(OTHER_ALIAS, 3)) }),
    )
    const metrics = { ...publicEngine().metrics!, kv_cache_percent: 97 }
    const engines = [
      publicEngine(ALIAS, { metrics }),
      publicEngine(OTHER_ALIAS, { metrics, model: gemma }),
    ]
    receive(publicSnapshot(engines), publicSnapshot(engines, { seconds: 4 }))

    const alarms = names('button').filter((name) => name.startsWith('KV cache'))
    expect(alarms).toEqual([
      expect.stringMatching(/^KV cache, Qwen3-8B, vLLM\b(?! engine)/),
      expect.stringMatching(/^KV cache, gemma-3-27b, vLLM\b(?! engine)/),
    ])
  })
})
