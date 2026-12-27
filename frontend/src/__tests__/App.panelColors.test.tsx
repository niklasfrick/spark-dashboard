import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import { DEFAULT_PRESET, PRESETS } from '../lib/color/presets'
import type { DashboardColors } from '../lib/dashboard/colors'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import {
  configurationResponse,
  configurationWrites,
  serveConfiguration,
  type FetchMock,
} from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { snapshotAt } from '../test/snapshot'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'

// The color of one series, picked in the settings of a panel: through the
// application, with the real session, loading and saving. No spec here names a
// preset or a color of one.
substituteWebSocket()

const GREEN = '#0A8F6C'
const NAMES = PRESETS[DEFAULT_PRESET].slotNames

function panel(id: string, type: string, x: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    type,
    geometry: { x, y: 0, w: 3, h: 4 },
    binding: { kind: 'follow' },
    window: '5m',
    ...extra,
  }
}

const TWO_NETWORKS = [
  panel('a', 'network-io', 0, { title: 'First' }),
  panel('b', 'network-io', 3, { title: 'Second' }),
]

async function edit(panels: unknown[], colors?: DashboardColors): Promise<FetchMock> {
  const fetchMock = serveConfiguration({
    document: JSON.stringify({
      version: DASHBOARD_SCHEMA_VERSION,
      ...(colors && { colors }),
      pages: [{ id: 'watch', name: 'Watch', panels }],
    }),
  })
  window.history.replaceState(null, '', '/pages/watch')
  render(<App />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
  act(() => MockWebSocket.instances.at(-1)!.receive(JSON.stringify(snapshotAt(1000))))
  await userEvent.click(button('Edit layout'))
  return fetchMock
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = (name: string | RegExp) => userEvent.click(button(name))
const settings = () => screen.getByRole('dialog', { name: / settings$/ })
const editor = (series: string) => screen.getByRole('group', { name: `Color of ${series}` })
const eight = (series: string) => within(editor(series)).getAllByRole('radio')
const hex = () => screen.getByRole('textbox', { name: 'Own color, hex' })

async function saved(fetchMock: FetchMock) {
  await press('Save layout')
  await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
  return JSON.parse(configurationWrites(fetchMock)[0])
}

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
})
afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('the color of a series in a panel’s settings', () => {
  it('is for this panel alone, and is written with the layout', async () => {
    const fetchMock = await edit(TWO_NETWORKS)
    await press('Configure First')
    await press(`Color of RX: ${NAMES[0]}`)
    expect(eight('RX')[0]).toBeChecked()
    expect(eight('RX').map((radio) => radio.closest('label')!.title)).toEqual(NAMES)
    expect(editor('RX')).toHaveTextContent('From the preset.')

    await userEvent.click(eight('RX')[4])
    expect(button(`Color of RX: ${NAMES[4]}`)).toHaveAttribute('aria-expanded', 'true')
    expect(editor('RX')).toHaveTextContent('Only in this panel.')

    await press('Done')
    await press('Configure Second')
    expect(button(`Color of RX: ${NAMES[0]}`)).toBeVisible()

    const { colors, pages } = await saved(fetchMock)
    expect(colors).toBeUndefined()
    expect(pages[0].panels.map((p: { colors?: unknown }) => p.colors)).toEqual([{ rx: 5 }, undefined])
  })

  it('goes to every panel that shows the series, and back one level at a time', async () => {
    const fetchMock = await edit(TWO_NETWORKS)
    await press('Configure First')
    await press(/^Color of RX/)
    expect(button('Use everywhere')).toHaveAttribute('aria-disabled', 'true')
    await userEvent.type(hex(), '{Control>}a{/Control}' + GREEN)
    await press('Use everywhere')
    expect(editor('RX')).toHaveTextContent('On every Network panel.')
    // It has done its work, and still has the focus.
    expect(button('Use everywhere')).toHaveFocus()

    await press('Done')
    await press('Configure Second')
    await press(`Color of RX: ${GREEN}`)
    expect(editor('RX')).toHaveTextContent('On every Network panel.')

    await userEvent.click(eight('RX')[2])
    expect(editor('RX')).toHaveTextContent('Only in this panel.')
    await press(`Reset to ${GREEN}`)
    expect(editor('RX')).toHaveTextContent('On every Network panel.')

    const { colors, pages } = await saved(fetchMock)
    expect(colors).toEqual({ preset: DEFAULT_PRESET, series: { 'network-io.rx': GREEN } })
    expect(pages[0].panels).toEqual(TWO_NETWORKS)
  })

  it('goes back to the preset’s from everywhere', async () => {
    const fetchMock = await edit(TWO_NETWORKS, {
      preset: DEFAULT_PRESET,
      series: { 'network-io.rx': GREEN },
    })
    await press('Configure First')
    await press(`Color of RX: ${GREEN}`)
    await press(`Reset to ${NAMES[0]}`)
    expect(editor('RX')).toHaveTextContent('From the preset.')
    expect(button('Reset')).toHaveFocus()
    expect(button('Reset')).toHaveAttribute('aria-disabled', 'true')

    expect((await saved(fetchMock)).colors).toBeUndefined()
  })

  it('is gone with the session when that is discarded', async () => {
    await edit(TWO_NETWORKS)
    await press('Configure First')
    await press(/^Color of RX/)
    await userEvent.click(eight('RX')[4])
    await press('Use everywhere')
    await press('Discard')
    await press('Discard changes')

    await press('Edit layout')
    await press('Configure First')
    expect(button(`Color of RX: ${NAMES[0]}`)).toBeVisible()
  })

  it('says when it is hard to tell from its neighbor, or not drawn as picked', async () => {
    await edit(TWO_NETWORKS)
    await press('Configure First')
    await press(/^Color of RX/)
    await userEvent.type(hex(), '{Control>}a{/Control}' + PRESETS[DEFAULT_PRESET].day.slots[1])
    expect(within(editor('RX')).getByRole('status')).toHaveTextContent('Hard to tell from TX in this panel.')

    await userEvent.type(hex(), '{Control>}a{/Control}#FFFFFF')
    expect(hex()).toHaveAccessibleDescription(/Darkened for Day/)
  })

  it('takes one Escape for itself and another for the settings', async () => {
    await edit(TWO_NETWORKS)
    await press('Configure First')
    await press(/^Color of RX/)
    act(() => hex().focus())
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Color of RX' })).toBeNull()
    expect(button(/^Color of RX/)).toHaveFocus()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button('Configure First')).toHaveFocus()
  })
})

describe('which series have a color to pick', () => {
  it('is the one of a panel that shows a single thing', async () => {
    const fetchMock = await edit([panel('cpu', 'cpu-utilization', 0)])
    await press('Configure CPU utilization')
    await press(/^Color of CPU utilization/)
    await userEvent.click(eight('CPU utilization')[6])
    expect((await saved(fetchMock)).pages[0].panels[0].colors).toEqual({ cpu: 7 })
  })

  it('is one for all the cores', async () => {
    const fetchMock = await edit([panel('cores', 'cpu-cores', 0, { form: 'heatmap' })])
    await press(/^Configure/)
    await press(/^Color of CPU cores/)
    await userEvent.click(eight('CPU cores')[6])
    await press('Use everywhere')
    expect((await saved(fetchMock)).colors.series).toEqual({ 'cpu-cores.*': 7 })
  })

  it('is each that the panel draws', async () => {
    await edit([panel('a', 'network-io', 0, { title: 'First', series: ['rx'] })])
    await press('Configure First')
    expect(within(settings()).getAllByRole('button', { name: /^Color of/ })).toHaveLength(1)
  })

  it('is none where no color would show', async () => {
    await edit([
      panel('cpu', 'cpu-utilization', 0, { form: 'figure', title: 'Figure' }),
      panel('logs', 'logs', 3, { title: 'Log' }),
    ])
    for (const title of ['Figure', 'Log']) {
      await press(`Configure ${title}`)
      expect(within(settings()).queryByRole('button', { name: /^Color of/ })).toBeNull()
      await press('Done')
    }
  })
})
