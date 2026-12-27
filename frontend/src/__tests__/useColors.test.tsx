import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import { useColors, usePageColors } from '../hooks/useColors'
import { useTheme } from '../hooks/useTheme'
import { usePageActions } from '../hooks/usePageActions'
import { DEFAULT_PRESET } from '../lib/color/presets'
import { resolveTheme } from '../lib/color/resolve'
import { changeColors, type DashboardColors } from '../lib/dashboard/colors'
import { DASHBOARD_SCHEMA_VERSION, type DashboardDocument } from '../lib/dashboard/schema'
import {
  configurationResponse,
  configurationWrites,
  serveConfiguration,
} from '../test/configurationServer'
import { snapshotAt } from '../test/snapshot'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'

substituteWebSocket()

const PLAIN: DashboardDocument = {
  version: DASHBOARD_SCHEMA_VERSION,
  pages: [{ id: 'watch', name: 'Watch', panels: [] }],
}
const COLORS: DashboardColors = {
  preset: DEFAULT_PRESET,
  ground: '#0000FF',
  series: { 'network-io.rx': '#1C1C8C' },
}
const BLUE: DashboardDocument = { ...PLAIN, colors: COLORS }

/** The page color `<html>` wears. */
const worn = () => document.documentElement.style.getPropertyValue('--page')
const pageOf = (colors: DashboardColors | undefined, theme: 'day' | 'night') =>
  resolveTheme(colors, theme).tokens.page

beforeEach(() => {
  document.documentElement.removeAttribute('style')
  window.localStorage.setItem('spark-dashboard:theme', 'day')
})

describe('the colors on the page', () => {
  it('are the document’s once it is there, in the theme on screen', () => {
    const { result, rerender } = renderHook(
      ({ document }: { document: DashboardDocument | null }) => ({
        colors: usePageColors(document),
        setTheme: useTheme()[1],
      }),
      { initialProps: { document: null as DashboardDocument | null } },
    )
    expect(worn()).toBe('')

    rerender({ document: BLUE })
    expect(worn()).toBe(pageOf(COLORS, 'day'))

    act(() => result.current.setTheme('night'))
    expect(worn()).toBe(pageOf(COLORS, 'night'))

    rerender({ document: PLAIN })
    expect(worn()).toBe(pageOf(undefined, 'night'))
  })

  it('can be tried out without being kept', () => {
    const { result } = renderHook(() => usePageColors(PLAIN))

    act(() => result.current.preview(COLORS))
    expect(worn()).toBe(pageOf(COLORS, 'day'))
    expect(result.current.colors).toEqual(COLORS)
    expect(Object.keys(window.localStorage)).toEqual(['spark-dashboard:theme'])

    act(() => result.current.preview(null))
    expect(worn()).toBe(pageOf(undefined, 'day'))
    expect(result.current.colors).toBeUndefined()
  })

  it('are the default outside a page', () => {
    const { result } = renderHook(() => useColors())
    expect(result.current.theme).toEqual(resolveTheme(undefined, 'day'))
  })
})

describe('the colors of a stored dashboard', () => {
  const PANELS = [
    {
      id: 'net',
      type: 'network-io',
      geometry: { x: 0, y: 0, w: 6, h: 4 },
      binding: { kind: 'follow' },
      window: '5m',
      colors: { tx: 4 },
    },
  ]

  it('are on the page, and outlive a saved layout', async () => {
    const document = { ...BLUE, pages: [{ id: 'watch', name: 'Watch', panels: PANELS }] }
    const fetchMock = serveConfiguration({ document: JSON.stringify(document) })
    window.history.replaceState(null, '', '/pages/watch')
    render(<App />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await act(() => configurationResponse(fetchMock))
    act(() => MockWebSocket.instances.at(-1)!.receive(JSON.stringify(snapshotAt(1000))))
    expect(worn()).toBe(pageOf(COLORS, 'day'))

    await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save layout' }))

    await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
    const written = JSON.parse(configurationWrites(fetchMock)[0])
    expect(written.colors).toEqual(COLORS)
    expect(written.pages[0].panels).toEqual(PANELS)
  })

  it('are written whole when they are set, and the pages with them', async () => {
    const save = vi.fn(async () => 'saved' as const)
    const { result } = renderHook(() =>
      usePageActions(BLUE, 'watch', save, async () => 'reset' as const),
    )
    const next = changeColors(COLORS, { ground: undefined })

    await act(() => result.current.setColors(next))
    expect(save).toHaveBeenCalledExactlyOnceWith({ ...BLUE, colors: next })
  })
})
