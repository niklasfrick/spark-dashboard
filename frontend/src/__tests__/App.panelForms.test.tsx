import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import {
  configurationResponse,
  configurationWrites,
  serveConfiguration,
  type ConfigurationServerOptions,
  type FetchMock,
} from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { snapshotAt } from '../test/snapshot'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import type { MetricsSnapshot } from '../types/metrics'

// Choosing how a panel is drawn, and which of its series it shows, through the
// application seam: real configuration loading and saving over the fetch stub,
// real panels on the real store. Which form fits which box is measurement, and
// is the browser suite's.
substituteWebSocket()

vi.mock('@/components/charts/TrendPlot', () => import('@/test/trendPlot'))

const GEOMETRY = { x: 0, y: 0, w: 6, h: 4 }
const power = { id: 'power', type: 'gpu-power', geometry: GEOMETRY }
const memory = { id: 'memory', type: 'memory', geometry: GEOMETRY }
const network = { id: 'net', type: 'network-io', geometry: GEOMETRY }

function stored(panels: unknown[], version = DASHBOARD_SCHEMA_VERSION): string {
  return JSON.stringify({ version, pages: [{ id: 'watch', name: 'Watch', panels }] })
}

/** A GPU drawing `watts` of its 300 W limit. */
function drawing(ts: number, watts: number, limit: number | null = 300): MetricsSnapshot {
  const snapshot = snapshotAt(ts)
  return { ...snapshot, gpu: { ...snapshot.gpu, power_watts: watts, power_limit_watts: limit } }
}

function receive(metrics: MetricsSnapshot) {
  act(() => MockWebSocket.instances.at(-1)!.receive(JSON.stringify(metrics)))
}

async function openPage(
  options: ConfigurationServerOptions,
  metrics = drawing(1000, 200),
): Promise<FetchMock> {
  const fetchMock = serveConfiguration(options)
  window.history.replaceState(null, '', '/pages/watch')
  render(<App />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
  receive(metrics)
  return fetchMock
}

const editLayout = () => userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
const configure = (title: string) =>
  userEvent.click(screen.getByRole('button', { name: `Configure ${title}` }))
const settings = () => screen.getByRole('dialog', { name: / settings$/ })
const chartTypes = () => within(settings()).getByRole('group', { name: 'Chart type' })
const choose = (type: string) =>
  userEvent.click(within(chartTypes()).getByRole('radio', { name: type }))
const series = (name: string) => within(settings()).getByRole('checkbox', { name })
const panel = (title: string) => screen.getByRole('region', { name: title })
/** What the panel is drawn as: a time chart's form, or the name of a readout. */
const chart = (title: string) => within(panel(title)).queryByTestId('chart')

/** The panels in the one write there is after a click on Save. */
async function save(fetchMock: FetchMock): Promise<Array<Record<string, unknown>>> {
  await userEvent.click(screen.getByRole('button', { name: 'Save layout' }))
  await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
  return JSON.parse(configurationWrites(fetchMock)[0]).pages[0].panels
}

/** Discard asks first only of a session that would lose something. */
async function discardAsks(): Promise<boolean> {
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
  return screen.queryByRole('button', { name: 'Discard changes' }) !== null
}

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
})

describe('choosing a chart type', () => {
  it('takes three clicks from the page, and shows in the panel at once', async () => {
    await openPage({ document: stored([power]) })
    expect(chart('GPU power')).toBeNull()

    await editLayout()
    await configure('GPU power')
    await choose('Line')

    expect(chart('GPU power')).toHaveAttribute('data-form', 'line')
  })

  it('is written by the save and drawn after a reload', async () => {
    const fetchMock = await openPage({ document: stored([power]) })
    await editLayout()
    await configure('GPU power')
    await choose('Area')
    expect(await save(fetchMock)).toMatchObject([{ id: 'power', form: 'area' }])

    cleanup()
    await openPage({ document: configurationWrites(fetchMock)[0] })
    expect(chart('GPU power')).toHaveAttribute('data-form', 'area')
  })

  it('is not written before the save, and Discard takes it back', async () => {
    const fetchMock = await openPage({ document: stored([power]) })
    await editLayout()
    await configure('GPU power')
    await choose('Columns')

    expect(await discardAsks()).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(chart('GPU power')).toBeNull()
    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it('leaves the session clean when it ends on the stored one', async () => {
    await openPage({ document: stored([{ ...power, form: 'line' }]) })
    await editLayout()
    await configure('GPU power')
    await choose('Table')
    await choose('Line')

    expect(await discardAsks()).toBe(false)
  })

  it('goes back to Auto by forgetting the choice', async () => {
    const fetchMock = await openPage({ document: stored([{ ...power, form: 'line' }]) })
    await editLayout()
    await configure('GPU power')
    await choose('Auto')

    expect(chart('GPU power')).toBeNull()
    expect((await save(fetchMock))[0]).not.toHaveProperty('form')
  })

  it('offers Auto and what the panel’s data can fill, and nothing else', async () => {
    await openPage({ document: stored([network]) })
    await editLayout()
    await configure('Network')

    const types = within(chartTypes()).getAllByRole('radio')
    expect(types.map((type) => type.closest('label')!.textContent)).toEqual([
      'Auto',
      'Figure',
      'Line',
      'Area',
      'Columns',
      'Stacked',
      'Table',
    ])
    expect(within(chartTypes()).getByRole('radio', { name: 'Auto' })).toBeChecked()
  })

  it('moves with the arrow keys', async () => {
    await openPage({ document: stored([network]) })
    await editLayout()
    await configure('Network')
    act(() => within(chartTypes()).getByRole('radio', { name: 'Auto' }).focus())

    await userEvent.keyboard('{ArrowRight}')
    expect(within(chartTypes()).getByRole('radio', { name: 'Figure' })).toBeChecked()
    expect(chart('Network')).toBeNull()

    await userEvent.keyboard('{ArrowDown}')
    expect(chart('Network')).toHaveAttribute('data-form', 'line')
  })

  it('says which one Auto is', async () => {
    await openPage({ document: stored([power]) })
    await editLayout()
    await configure('GPU power')

    expect(within(chartTypes()).getByRole('radio', { name: 'Auto' })).toHaveAccessibleDescription(
      'Auto shows a gauge here.',
    )
    await choose('Line')
    expect(chartTypes()).toHaveTextContent('Auto would show a gauge.')
  })

  it('says why another is drawn where the data cannot fill it, and keeps the choice', async () => {
    const fetchMock = await openPage({ document: stored([power]) }, drawing(1000, 200, null))
    await editLayout()
    await configure('GPU power')
    await choose('Level')

    expect(chartTypes()).toHaveTextContent('No full scale here for a level. Showing a figure.')
    expect(await save(fetchMock)).toMatchObject([{ form: 'level' }])
  })

  it('is not offered on a panel that draws itself', async () => {
    await openPage({ document: stored([{ id: 'logs', type: 'logs', geometry: GEOMETRY }]) })
    await editLayout()
    await configure('Logs')

    expect(within(settings()).queryByRole('group', { name: 'Chart type' })).toBeNull()
    expect(within(settings()).queryByRole('group', { name: 'Series' })).toBeNull()
  })

  it('comes back with the panel on Undo, and so do its series', async () => {
    const chosen = { ...memory, form: 'table', series: ['gpu', 'free'], window: '15m' }
    const fetchMock = await openPage({ document: stored([chosen]) })
    await editLayout()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Memory' }))
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    expect(await save(fetchMock)).toMatchObject([chosen])
  })
})

describe('the settings themselves', () => {
  it('open on a double click on the panel, but not on one on its buttons', async () => {
    await openPage({ document: stored([power, { ...network, geometry: { ...GEOMETRY, x: 6 } }]) })
    await userEvent.dblClick(within(panel('GPU power')).getByRole('heading'))
    expect(screen.queryByRole('dialog')).toBeNull()

    await editLayout()
    await userEvent.dblClick(within(panel('GPU power')).getByRole('heading'))
    expect(screen.getByRole('dialog', { name: 'GPU power settings' })).toBeInTheDocument()

    await userEvent.dblClick(screen.getByRole('button', { name: 'Remove Network' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('offer a time window only to a chart type that covers one', async () => {
    const fetchMock = await openPage({ document: stored([{ ...power, window: '10m' }]) })
    await editLayout()
    await configure('GPU power')
    const window = () => within(settings()).queryByRole('group', { name: 'Time window' })

    expect(window()).toBeNull()
    await choose('Line')
    expect(within(window()!).getByRole('radio', { name: '10 min' })).toBeChecked()
    await choose('Level')
    expect(window()).toBeNull()

    // Out of sight is not gone.
    expect(await save(fetchMock)).toMatchObject([{ form: 'level', window: '10m' }])
  })
})

describe('choosing the series', () => {
  it('takes one off the chart, and the save writes the ones that stay', async () => {
    const fetchMock = await openPage({ document: stored([network]) })
    await editLayout()
    await configure('Network')
    expect(within(panel('Network')).getByTestId('chart-series-TX')).toBeInTheDocument()

    await userEvent.click(series('TX'))
    expect(within(panel('Network')).queryByTestId('chart-series-TX')).toBeNull()
    expect(await save(fetchMock)).toMatchObject([{ id: 'net', series: ['rx'] }])
  })

  it('does not let the last one go', async () => {
    await openPage({ document: stored([network]) })
    await editLayout()
    await configure('Network')
    await userEvent.click(series('RX'))

    expect(series('TX')).toBeDisabled()
    await userEvent.click(series('TX'))
    expect(series('TX')).toBeChecked()
    expect(within(panel('Network')).getByTestId('chart-series-TX')).toBeInTheDocument()
  })

  it('stores nothing once all are back', async () => {
    await openPage({ document: stored([network]) })
    await editLayout()
    await configure('Network')
    await userEvent.click(series('RX'))
    await userEvent.click(series('RX'))

    expect(await discardAsks()).toBe(false)
  })

  it('says which ones the chart type leaves out', async () => {
    await openPage({ document: stored([memory]) })
    await editLayout()
    await configure('Memory')
    const leftOut = () =>
      within(settings())
        .getAllByRole('checkbox')
        .map((box) => box.closest('label')!.textContent!)
        .filter((text) => text.includes('Not in this chart type'))

    expect(leftOut()).toEqual(['FreeNot in this chart type'])
    await choose('Gauge')
    expect(leftOut()).toHaveLength(4)
    await choose('Table')
    expect(leftOut()).toEqual([])
  })

  it('ticks the sum alone for a form that adds no parts up, and adds those that are ticked', async () => {
    const fetchMock = await openPage({ document: stored([{ ...memory, form: 'line' }]) })
    await editLayout()
    await configure('Memory')
    const ticked = () =>
      within(settings())
        .getAllByRole('checkbox', { checked: true })
        .map((box) => box.closest('label')!.textContent)
    const lines = () =>
      within(panel('Memory')).getAllByTestId(/^chart-series-/).map(({ dataset }) => dataset.testid)

    expect(ticked()).toEqual(['Used'])
    expect(lines()).toEqual(['chart-series-Used'])

    await userEvent.click(series('Cache'))
    expect(ticked()).toEqual(['Used', 'Cache'])
    expect(lines()).toEqual(['chart-series-Used', 'chart-series-Cache'])

    await choose('Stacked')
    expect(ticked()).toHaveLength(2)
    await userEvent.click(series('GPU'))
    await userEvent.click(series('CPU'))
    await userEvent.click(within(settings()).getByRole('checkbox', { name: /^Free/ }))
    expect((await save(fetchMock))[0]).not.toHaveProperty('series')
  })

  it('is not offered where there is only one', async () => {
    await openPage({ document: stored([power]) })
    await editLayout()
    await configure('GPU power')

    expect(within(settings()).queryByRole('group', { name: 'Series' })).toBeNull()
  })
})

describe('a stored page', () => {
  it('from before chart types loads as it was, and nothing is written', async () => {
    const fetchMock = await openPage({ document: stored([power, network], 2) })

    expect(screen.queryByRole('alert')).toBeNull()
    expect(chart('GPU power')).toBeNull()
    expect(chart('Network')).toHaveAttribute('data-form', 'line')
    expect(within(panel('Network')).getAllByTestId(/^chart-series-/)).toHaveLength(2)
    expect(configurationWrites(fetchMock)).toEqual([])

    await editLayout()
    expect(await discardAsks()).toBe(false)
  })

  it('with a chart type its panel cannot be drawn in keeps the panel, on Auto', async () => {
    await openPage({ document: stored([{ ...network, form: 'gauge' }, { ...power, form: 'pie' }]) })

    expect(chart('Network')).toHaveAttribute('data-form', 'line')
    expect(panel('GPU power')).toHaveTextContent('200')
    await editLayout()
    await configure('Network')
    expect(within(chartTypes()).getByRole('radio', { name: 'Auto' })).toBeChecked()
  })

  it('that is read-only is drawn as stored, and can be tried out but not saved', async () => {
    await openPage({ document: stored([{ ...power, form: 'line' }]), readOnly: true })
    expect(chart('GPU power')).toHaveAttribute('data-form', 'line')

    await editLayout()
    await configure('GPU power')
    await choose('Area')
    expect(chart('GPU power')).toHaveAttribute('data-form', 'area')
    expect(screen.getByRole('button', { name: 'Save layout' })).toBeDisabled()
  })
})

describe('the preview', () => {
  it('holds still while snapshots keep arriving', async () => {
    await openPage({ document: stored([{ ...power, form: 'line' }]) })
    await editLayout()
    await configure('GPU power')
    await choose('Area')
    const values = () =>
      within(panel('GPU power')).getByTestId('chart-series-GPU power').dataset.values

    expect(values()).toBe('200')
    receive(drawing(2000, 280))
    expect(values()).toBe('200')
    expect(panel('GPU power')).not.toHaveTextContent('280')

    await choose('Table')
    expect(panel('GPU power')).not.toHaveTextContent('280')
  })

  it('still says what is missing under a chosen chart type', async () => {
    const pinned = { ...power, form: 'gauge', binding: { kind: 'gpu', index: 7 } }
    await openPage({ document: stored([pinned]) })

    expect(panel('GPU power')).toHaveTextContent('GPU 7')
    expect(chart('GPU power')).toBeNull()
  })
})
