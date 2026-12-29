import '@/index.css'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '@/App'
import { DASHBOARD_SCHEMA_VERSION } from '@/lib/dashboard/schema'
import { serveConfiguration } from '@/test/configurationServer'
import { snapshotAt } from '@/test/snapshot'
import { MockWebSocket, substituteWebSocket } from '@/test/websocket'

// Chart types in boxes of a real size, and the settings they are chosen in
// beside the panel. jsdom measures every box as 0 x 0, which fits any form.

const desktop = { width: window.innerWidth, height: window.innerHeight }
const LAPTOP = { width: 1280, height: 800 }
const PHONE = { width: 390, height: 844 }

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

afterEach(async () => {
  vi.unstubAllGlobals()
  await browserPage.viewport(desktop.width, desktop.height)
})

interface Placed {
  id: string
  type: string
  geometry: { x: number; y: number; w: number; h: number }
  form?: string
}

const ENGINE = {
  engine_type: 'Vllm',
  endpoint: 'http://localhost:8000',
  status: { type: 'Running' },
  model: { name: 'qwen4-35b-a3b' },
  metrics: {
    tokens_per_sec: 38.4,
    avg_tokens_per_sec: 149.9,
    per_request_tps: 136.3,
    total_generation_tokens: 4_598_242,
  },
  retained_since: null,
  recent_requests: [],
  deployment_mode: 'Native',
}

async function openPage(panels: Placed[], viewport = LAPTOP): Promise<void> {
  await browserPage.viewport(viewport.width, viewport.height)
  serveConfiguration({
    document: JSON.stringify({
      version: DASHBOARD_SCHEMA_VERSION,
      pages: [{ id: 'p', name: 'P', panels }],
    }),
  })
  render(<App />)
  await screen.findAllByRole('region')
  for (const [i, util] of [40, 44, 41, 42].entries()) {
    const snapshot = snapshotAt(1000 + i * 500, util)
    const gpu = { ...snapshot.gpu, power_watts: 100 + util, power_limit_watts: 300 }
    const frame = { ...snapshot, gpu, engines: [ENGINE] }
    act(() => MockWebSocket.instances.at(-1)!.receive(JSON.stringify(frame)))
  }
}

async function configure(title: string): Promise<HTMLElement> {
  const menu = screen.queryByRole('button', { name: 'Open menu' })
  if (menu) await userEvent.click(menu)
  const edit = screen.queryByRole('button', { name: 'Edit layout' })
  if (edit) await userEvent.click(edit)
  await userEvent.click(screen.getByRole('button', { name: `Configure ${title}` }))
  return screen.findByRole('dialog', { name: `${title} settings` })
}

const choose = (type: string) => userEvent.click(screen.getByRole('radio', { name: type }))
const panel = (title: string) => screen.getByRole('region', { name: title })

function overlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

/** The dialog is whole on screen and off the panel it is for. */
async function besidePanel(dialog: HTMLElement, title: string, viewport = LAPTOP): Promise<void> {
  await waitFor(() => {
    const box = dialog.getBoundingClientRect()
    expect(overlap(box, panel(title).getBoundingClientRect()), title).toBe(false)
    expect(box.top, title).toBeGreaterThanOrEqual(0)
    expect(box.left, title).toBeGreaterThanOrEqual(0)
    expect(box.right, title).toBeLessThanOrEqual(viewport.width)
    expect(box.bottom, title).toBeLessThanOrEqual(viewport.height)
  })
}

const small = { x: 0, y: 0, w: 1, h: 1 }

describe('a chart type its box has no room for', () => {
  it('gives way to a denser one, says so, and comes back when the box grows', async () => {
    await openPage([{ id: 'power', type: 'gpu-power', geometry: small }])
    await configure('GPU power')
    await choose('Gauge')

    const settings = screen.getByRole('dialog')
    await waitFor(() =>
      expect(settings).toHaveTextContent('Too small for a gauge. Enlarge the panel.'),
    )
    // The value stays, whatever draws it.
    expect(panel('GPU power')).toHaveTextContent('142')

    await browserPage.viewport(3840, 2160)
    await waitFor(() => expect(settings).toHaveTextContent('Auto would show a gauge.'))
    expect(within(settings).getByRole('radio', { name: 'Gauge' })).toBeChecked()
  })

  it('draws a chosen line without its axes, with the value above it', async () => {
    await openPage([{ id: 'util', type: 'gpu-utilization', geometry: { ...small, w: 2 }, form: 'line' }])

    expect(panel('GPU utilization')).toHaveTextContent('42')
    await waitFor(() => expect(panel('GPU utilization')).not.toHaveTextContent('100'))
    expect(within(panel('GPU utilization')).getByRole('img').querySelector('path')).not.toBeNull()
  })
})

describe('a token total its box has no room for in full', () => {
  it.each(['figure', 'table', 'line'])(
    'is short in a %s, the settings say so, and it is in full when the box grows',
    async (form) => {
      const geometry = { x: 0, y: 0, w: 1, h: 3 }
      await openPage([{ id: 'decode', type: 'engine-decode-throughput', geometry, form }])
      const settings = await configure('Decode throughput')
      const totals = within(settings).getByRole('checkbox', { name: 'Shorten token totals' })
      await waitFor(() =>
        expect(settings).toHaveTextContent('Too small for the full number. Enlarge the panel.'),
      )
      expect(panel('Decode throughput')).toHaveTextContent('4.6M')
      expect(totals).not.toBeChecked()

      await browserPage.viewport(3840, 1600)
      await waitFor(() => expect(settings).toHaveTextContent('4.6M instead of 4,598,242.'))
      expect(panel('Decode throughput')).toHaveTextContent('4,598,242')
      await userEvent.click(totals)
      expect(panel('Decode throughput')).toHaveTextContent('4.6M')
    },
  )
})

describe('the settings of a panel', () => {
  it('open off the panel wherever it is on a laptop, and all of them are in reach', async () => {
    await openPage([
      { id: 'mem', type: 'memory', geometry: { x: 0, y: 0, w: 6, h: 3 } },
      { id: 'power', type: 'gpu-power', geometry: { x: 6, y: 0, w: 6, h: 3 } },
      { id: 'net', type: 'network-io', geometry: { x: 0, y: 3, w: 12, h: 2 } },
      { id: 'cpu', type: 'cpu-utilization', geometry: { x: 9, y: 5, w: 3, h: 3 } },
    ])

    for (const title of ['Memory', 'GPU power', 'Network', 'CPU utilization']) {
      const dialog = await configure(title)
      await besidePanel(dialog, title)
      const done = within(dialog).getByRole('button', { name: 'Done' })
      done.scrollIntoView({ block: 'nearest' })
      const { left, top, width, height } = done.getBoundingClientRect()
      expect(done.contains(document.elementFromPoint(left + width / 2, top + height / 2))).toBe(true)
      await userEvent.click(done)
    }
  })

  it('leave the whole panel in view on a phone, first in the column or last', async () => {
    const types = ['cpu-utilization', 'gpu-power', 'network-io', 'memory']
    await openPage(
      types.map((type, y) => ({ id: type, type, geometry: { x: 0, y: y * 2, w: 12, h: 2 } })),
      PHONE,
    )

    for (const title of ['CPU utilization', 'Memory']) {
      const dialog = await configure(title)
      await besidePanel(dialog, title, PHONE)
      const header = screen.getByRole('banner').getBoundingClientRect()
      expect(panel(title).getBoundingClientRect().top).toBeGreaterThanOrEqual(header.bottom - 1)
      expect(panel(title).getBoundingClientRect().bottom).toBeLessThanOrEqual(PHONE.height)
      // The keyboard would take the room the panel is in.
      expect(within(dialog).getByRole('textbox', { name: 'Title' })).not.toHaveFocus()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
    }
  })

  it('name each chart type on one line in its tile', async () => {
    await openPage([{ id: 'mem', type: 'memory', geometry: { x: 0, y: 0, w: 4, h: 4 } }])
    const dialog = await configure('Memory')

    for (const type of within(dialog).getAllByRole('radio')) {
      const tile = type.closest('label')!
      expect(tile.scrollWidth, tile.textContent!).toBeLessThanOrEqual(tile.clientWidth)
      expect(tile.scrollHeight, tile.textContent!).toBeLessThanOrEqual(tile.clientHeight)
    }
  })
})
