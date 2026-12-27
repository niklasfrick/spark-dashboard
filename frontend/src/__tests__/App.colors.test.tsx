import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import { DEFAULT_PRESET, PRESET_IDS, PRESETS } from '../lib/color/presets'
import { resolveTheme } from '../lib/color/resolve'
import type { DashboardColors } from '../lib/dashboard/colors'
import { DASHBOARD_SCHEMA_VERSION } from '../lib/dashboard/schema'
import {
  configurationResponse,
  configurationWrites,
  serveConfiguration,
  type ConfigurationServerOptions,
  type FetchMock,
} from '../test/configurationServer'
import { gridSubstitute } from '../test/gridSubstitute'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'
import { stubWindowWidth } from '../test/windowWidth'

// The colors of the whole dashboard, picked over the page they change: through
// the application, with the real loading and saving over the fetch stub. What the
// page wears is read off <html>. Only the spec on Catppuccin names a preset or a color
// of one.
substituteWebSocket()

/** The one after the default, which is where an arrow key goes. */
const OTHER = PRESET_IDS[(PRESET_IDS.indexOf(DEFAULT_PRESET) + 1) % PRESET_IDS.length]
const GREEN = '#0A8F6C'

const NETWORK = {
  id: 'net',
  type: 'network-io',
  geometry: { x: 0, y: 0, w: 6, h: 4 },
  binding: { kind: 'follow' },
  window: '5m',
  colors: { tx: 4 },
}

function stored(colors?: DashboardColors): string {
  return JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    ...(colors && { colors }),
    pages: [
      { id: 'watch', name: 'Watch', panels: [NETWORK] },
      { id: 'wall', name: 'Wall', panels: [] },
    ],
  })
}

async function openPage(options: ConfigurationServerOptions = {}): Promise<FetchMock> {
  const fetchMock = serveConfiguration({ document: stored(), ...options })
  window.history.replaceState(null, '', '/pages/watch')
  render(<App />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
  act(() => MockWebSocket.instances.at(-1)!.onopen?.(new Event('open')))
  return fetchMock
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const colorsButton = () => button('Colors')
const dialog = () => screen.getByRole('dialog', { name: 'Colors' })
const noDialog = () => expect(screen.queryByRole('dialog', { name: 'Colors' })).toBeNull()
const tile = (name: string) => within(dialog()).getByRole('radio', { name })
const hex = (name: string) => within(dialog()).getByRole('textbox', { name: `${name}, hex` })
const inDialog = (name: string | RegExp) => within(dialog()).getByRole('button', { name })
const press = (name: string | RegExp) => userEvent.click(inDialog(name))

async function type(field: HTMLElement, text: string) {
  await userEvent.clear(field)
  await userEvent.type(field, text)
}

const worn = (token = 'page') =>
  document.documentElement.style.getPropertyValue(`--${token}`)
const tokens = (colors?: DashboardColors) => resolveTheme(colors, 'day').tokens
const expectWorn = (colors?: DashboardColors) => {
  const { page, select } = tokens(colors)
  expect([worn(), worn('select')]).toEqual([page, select])
}

const written = (fetchMock: FetchMock, at = 0) => JSON.parse(configurationWrites(fetchMock)[at])

beforeEach(() => {
  MockWebSocket.instances = []
  gridSubstitute.reset()
  window.localStorage.setItem('spark-dashboard:theme', 'day')
})
afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('picking a preset', () => {
  it('offers Catppuccin under its name, and the theme switch goes between its flavors', async () => {
    await openPage()
    await userEvent.click(colorsButton())
    const group = within(dialog()).getByRole('group', { name: 'Catppuccin' })
    expect(within(group).getAllByRole('radio').map((radio) => radio.getAttribute('aria-label')))
      .toEqual(['Latte and Frappé', 'Latte and Macchiato', 'Latte and Mocha'])

    await userEvent.click(tile('Latte and Mocha'))
    expect(worn('panel')).toBe('#EFF1F5')
    await userEvent.click(screen.getByRole('button', { name: 'Night theme' }))
    expect(worn('panel')).toBe('#1E1E2E')
    expect(tile('Latte and Mocha')).toBeChecked()
  })

  it('works by keyboard alone, shows on the page at once, and is written once', async () => {
    const fetchMock = await openPage()
    colorsButton().focus()
    await userEvent.keyboard('{Enter}')
    expect(dialog()).toHaveFocus()
    expect(within(dialog()).getAllByRole('radio').map((radio) => radio.closest('label')!.textContent))
      .toEqual(PRESET_IDS.map((id) => PRESETS[id].name))

    await userEvent.tab()
    expect(tile(PRESETS[DEFAULT_PRESET].name)).toHaveFocus()
    expect(tile(PRESETS[DEFAULT_PRESET].name)).toBeChecked()
    await userEvent.keyboard('{ArrowDown}')
    expect(tile(PRESETS[OTHER].name)).toBeChecked()
    expectWorn({ preset: OTHER })
    expect(within(dialog()).getByText(/^This is a preview\./)).toBeVisible()
    expect(configurationWrites(fetchMock)).toEqual([])

    inDialog('Save colors').focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(noDialog)
    expect(configurationWrites(fetchMock)).toHaveLength(1)
    expect(written(fetchMock)).toEqual({ ...JSON.parse(stored()), colors: { preset: OTHER } })
    expectWorn({ preset: OTHER })
    expect(colorsButton()).toHaveFocus()
  })

  it.each([
    ['Escape', () => userEvent.keyboard('{Escape}')],
    ['Discard', () => press('Discard')],
    ['the button it opened from', () => userEvent.click(colorsButton())],
  ])('is off the page again on %s', async (_, close) => {
    const fetchMock = await openPage()
    await userEvent.click(colorsButton())
    await userEvent.click(tile(PRESETS[OTHER].name))
    await close()

    noDialog()
    expectWorn()
    expect(colorsButton()).toHaveFocus()
    expect(configurationWrites(fetchMock)).toEqual([])

    await userEvent.click(colorsButton())
    expect(tile(PRESETS[DEFAULT_PRESET].name)).toBeChecked()
    expect(within(dialog()).queryByText(/^This is a preview\./)).toBeNull()
  })

  it('keeps the colors chosen for one series or one panel', async () => {
    const series = { 'network-io.rx': 3 } as const
    const fetchMock = await openPage({ document: stored({ preset: DEFAULT_PRESET, series }) })
    await userEvent.click(colorsButton())
    await userEvent.click(tile(PRESETS[OTHER].name))
    await press('Save colors')

    await waitFor(noDialog)
    expect(written(fetchMock).colors).toEqual({ preset: OTHER, series })
    expect(written(fetchMock).pages[0].panels).toEqual([NETWORK])
  })
})

describe('colors of one’s own', () => {
  it('replace the background, the accent and any of the eight', async () => {
    const fetchMock = await openPage()
    await userEvent.click(colorsButton())
    await type(hex('Background'), GREEN)
    fireEvent.change(within(dialog()).getByLabelText('Accent'), { target: { value: '#3a2080' } })
    const own = { preset: DEFAULT_PRESET, ground: GREEN, accent: '#3A2080' } as const
    expectWorn(own)

    const second = PRESETS[DEFAULT_PRESET].slotNames[1]
    await press(`Series color 2, ${second}`)
    await type(hex(second), GREEN.toLowerCase())
    await press('Save colors')

    await waitFor(noDialog)
    expect(written(fetchMock).colors).toEqual({ ...own, slots: { 2: GREEN } })
  })

  it('stand beside the presets, and come back after one was tried', async () => {
    await openPage()
    await userEvent.click(colorsButton())
    expect(within(dialog()).queryByRole('radio', { name: 'Custom' })).toBeNull()

    await type(hex('Accent'), GREEN)
    const own = { preset: DEFAULT_PRESET, accent: GREEN } as const
    expect(tile('Custom')).toBeChecked()

    await userEvent.click(tile(PRESETS[OTHER].name))
    expectWorn({ preset: OTHER })
    await userEvent.click(tile('Custom'))
    expectWorn(own)
    expect(hex('Accent')).toHaveValue(GREEN)
  })

  it('go back to the preset’s one at a time, or all together', async () => {
    const own: DashboardColors = {
      preset: OTHER,
      ground: '#0000FF',
      accent: GREEN,
      slots: { 1: GREEN },
    }
    await openPage({ document: stored(own) })
    await userEvent.click(colorsButton())
    await press('Reset background')
    expectWorn({ ...own, ground: undefined })
    expect(inDialog('Reset background')).toHaveAttribute('aria-disabled', 'true')

    await press('Series color 1, your own')
    await press(`Reset to ${PRESETS[OTHER].slotNames[0]}`)
    expect(inDialog(`Series color 1, ${PRESETS[OTHER].slotNames[0]}`)).toBeVisible()

    await press(`Reset to ${PRESETS[DEFAULT_PRESET].name}`)
    expectWorn()
    expect(tile(PRESETS[DEFAULT_PRESET].name)).toBeChecked()
  })

  it('stay at the last good one while what is typed is none, and say so', async () => {
    await openPage()
    await userEvent.click(colorsButton())
    await type(hex('Accent'), GREEN)
    await type(hex('Accent'), '#0A8F')
    expect(within(dialog()).queryByRole('alert')).toBeNull()

    await userEvent.tab()
    expect(hex('Accent')).toHaveValue('#0A8F')
    expect(hex('Accent')).toBeInvalid()
    expect(hex('Accent')).toHaveAccessibleDescription(/Write a color as #RRGGBB\./)
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Write a color as #RRGGBB.')
    expectWorn({ preset: DEFAULT_PRESET, accent: GREEN })
  })

  it('come with notes that are announced and belong to the field', async () => {
    await openPage()
    await userEvent.click(colorsButton())
    const first = PRESETS[DEFAULT_PRESET].slotNames[0]
    await press(`Series color 1, ${first}`)
    const live = within(dialog()).getByRole('group', { name: first }).querySelector('[role=status]')!
    expect(live).toBeEmptyDOMElement()

    await type(hex(first), '#C0142C')
    expect(live).toHaveTextContent('Close to the critical red.')
    expect(hex(first)).toHaveAccessibleDescription(/Close to the critical red\./)
  })

  it('take one Escape for the open color and another for the dialog', async () => {
    await openPage()
    await userEvent.click(colorsButton())
    const name = `Series color 1, ${PRESETS[DEFAULT_PRESET].slotNames[0]}`
    await press(name)
    await userEvent.tab()
    await userEvent.keyboard('{Escape}')
    expect(inDialog(name)).toHaveFocus()
    expect(inDialog(name)).toHaveAttribute('aria-expanded', 'false')

    await userEvent.keyboard('{Escape}')
    noDialog()
  })
})

describe('a draft that is not saved', () => {
  const question = () => screen.queryByRole('group', { name: 'Confirm discard' })

  it.each([
    ['Escape', () => userEvent.keyboard('{Escape}')],
    ['the button it opened from', () => userEvent.click(colorsButton())],
    ['Discard', () => press('Discard')],
  ])('with own colors in it is dropped on %s only after a question', async (_, close) => {
    const fetchMock = await openPage()
    await userEvent.click(colorsButton())
    await type(hex('Accent'), GREEN)
    await close()
    expect(question()).toHaveTextContent('Discard your colors?')
    expect(inDialog('Keep editing')).toHaveFocus()
    expectWorn({ preset: DEFAULT_PRESET, accent: GREEN })

    await userEvent.keyboard('{Enter}')
    expect(question()).toBeNull()
    expect(hex('Accent')).toHaveValue(GREEN)

    // Also once a preset is tried over them: they are still in "Custom".
    await userEvent.click(tile(PRESETS[OTHER].name))
    await close()
    await press('Discard colors')
    noDialog()
    expectWorn()
    expect(colorsButton()).toHaveFocus()
    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it.each([
    ['the own colors are', {}],
    ['the own colors and that of a single series are', { series: { 'network-io.rx': 6 } }],
  ] as const)('goes without a question where %s the stored ones', async (_, series) => {
    const own = { preset: DEFAULT_PRESET, accent: GREEN, ...series } as const
    await openPage({ document: stored(own) })
    await userEvent.click(colorsButton())
    await userEvent.click(tile(PRESETS[OTHER].name))
    await userEvent.keyboard('{Escape}')
    noDialog()
    expectWorn(own)
  })

  it('outlives a press on the page, which closes the dialog only without one', async () => {
    await openPage()
    await userEvent.click(colorsButton())
    await userEvent.click(document.querySelector('main')!)
    noDialog()

    await userEvent.click(colorsButton())
    await userEvent.click(tile(PRESETS[OTHER].name))
    await userEvent.click(document.querySelector('main')!)
    expectWorn({ preset: OTHER })
    expect(dialog()).toBeVisible()
  })

  it('goes along to another page, and is saved with every page', async () => {
    const fetchMock = await openPage()
    await userEvent.click(colorsButton())
    await userEvent.click(tile(PRESETS[OTHER].name))
    await userEvent.click(screen.getByRole('link', { name: 'Wall' }))
    expect(window.location.pathname).toMatch(/^\/pages\/wall/)
    expectWorn({ preset: OTHER })

    await press('Save colors')
    await waitFor(noDialog)
    expect(written(fetchMock)).toEqual({ ...JSON.parse(stored()), colors: { preset: OTHER } })
    expect(colorsButton()).toHaveFocus()
  })

  it('waits while the layout is edited, stays out of that, and comes back', async () => {
    const fetchMock = await openPage()
    await userEvent.click(colorsButton())
    await userEvent.click(tile(PRESETS[OTHER].name))
    await userEvent.click(button('Edit layout'))
    noDialog()
    expectWorn()

    // Nothing of it is in the session: that has only what is done in it.
    await userEvent.click(button('Configure Network'))
    await userEvent.click(button(/^Color of RX/))
    await userEvent.click(within(screen.getByRole('group', { name: 'Color of RX' })).getAllByRole('radio')[5])
    await userEvent.click(button('Use everywhere'))
    await userEvent.click(button('Save layout'))
    await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
    const series = { 'network-io.rx': 6 }
    expect(written(fetchMock).colors).toEqual({ preset: DEFAULT_PRESET, series })

    expect(dialog()).toBeVisible()
    expectWorn({ preset: OTHER })
    await press('Save colors')
    await waitFor(noDialog)
    expect(written(fetchMock, 1).colors).toEqual({ preset: OTHER, series })
    expect(written(fetchMock, 1).pages).toEqual(written(fetchMock).pages)
  })

  it('leaves a session it did not change clean, and does not come back when there is none', async () => {
    await openPage()
    await userEvent.click(colorsButton())
    act(() => button('Edit layout').focus())
    await userEvent.keyboard('{Enter}')
    await userEvent.click(button('Discard'))
    expect(button('Edit layout')).toBeVisible()
    noDialog()

    await userEvent.click(colorsButton())
    await userEvent.click(tile(PRESETS[OTHER].name))
    await userEvent.click(button('Edit layout'))
    await userEvent.click(button('Discard'))
    expect(screen.queryByRole('group', { name: 'Confirm discard' })).toBeNull()
    expect(dialog()).toBeVisible()
  })

  it('has the browser ask before a reload drops it', async () => {
    await openPage()
    const held = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    await userEvent.click(colorsButton())
    expect(held()).toBe(false)
    await userEvent.click(tile(PRESETS[OTHER].name))
    expect(held()).toBe(true)
    await press('Discard')
    expect(held()).toBe(false)
  })
})

describe('saving the colors', () => {
  it('that fails keeps the draft and says so', async () => {
    const fetchMock = await openPage({ putStatus: 500 })
    await userEvent.click(colorsButton())
    await type(hex('Accent'), GREEN)
    await press('Save colors')

    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(
      'The colors were not saved. They are still here, so you can try again.',
    )
    expect(configurationWrites(fetchMock)).toHaveLength(1)
    expect(hex('Accent')).toHaveValue(GREEN)
    expectWorn({ preset: DEFAULT_PRESET, accent: GREEN })
    expect(inDialog('Save colors')).toHaveFocus()
  })

  it('is not possible on a read-only dashboard, which can still show them', async () => {
    const fetchMock = await openPage({ readOnly: true })
    await userEvent.click(colorsButton())
    expect(dialog()).toHaveTextContent('This dashboard is read-only, so colors cannot be saved.')
    expect(inDialog('Save colors')).toBeDisabled()

    await userEvent.click(tile(PRESETS[OTHER].name))
    expectWorn({ preset: OTHER })
    expect(inDialog('Save colors')).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    expectWorn()
    expect(configurationWrites(fetchMock)).toEqual([])
  })

  it('and the layout after it, from another browser, keep each other', async () => {
    const first = await openPage()
    await userEvent.click(colorsButton())
    await userEvent.click(tile(PRESETS[OTHER].name))
    await press('Save colors')
    await waitFor(noDialog)

    cleanup()
    gridSubstitute.reset()
    const second = await openPage({ document: configurationWrites(first)[0] })
    await userEvent.click(button('Edit layout'))
    await userEvent.click(button('Remove Network'))
    await userEvent.click(button('Save layout'))
    await waitFor(() => expect(configurationWrites(second)).toHaveLength(1))
    expect(written(second).colors).toEqual({ preset: OTHER })
    expect(written(second).pages[0].panels).toEqual([])
  })
})

describe('on a phone', () => {
  it('the menu gives way to the dialog, and the burger has the focus after it', async () => {
    stubWindowWidth(390)
    await openPage()
    await userEvent.click(button('Open menu'))
    await userEvent.click(colorsButton())

    expect(screen.queryByTestId('menu-scrim')).toBeNull()
    expect(document.querySelector('main')).not.toHaveAttribute('inert')
    expect(dialog()).toHaveFocus()
    // The page can be scrolled, which starts with a press on it.
    await userEvent.click(document.querySelector('main')!)
    expect(dialog()).toBeVisible()

    await userEvent.click(tile(PRESETS[OTHER].name))
    // The menu can still be opened over a draft, for the theme and the pages.
    await userEvent.click(button('Open menu'))
    expect(button('Close menu')).toBeVisible()
    await userEvent.click(button('Close menu'))

    await press('Discard')
    expect(button('Open menu')).toHaveFocus()
    expectWorn()
  })
})
