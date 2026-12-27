import '@/index.css'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '@/App'
import { difference, type Hex, type Theme } from '@/lib/color/oklch'
import { paint, resolveTheme } from '@/lib/color/resolve'
import type { DashboardColors } from '@/lib/dashboard/colors'
import { panelDescription } from '@/lib/dashboard/descriptions'
import type { PanelForm } from '@/lib/dashboard/forms'
import type { PanelType } from '@/lib/dashboard/panels'
import { DASHBOARD_SCHEMA_VERSION } from '@/lib/dashboard/schema'
import { serveConfiguration } from '@/test/configurationServer'
import { snapshotAt } from '@/test/snapshot'
import { MockWebSocket, substituteWebSocket } from '@/test/websocket'

// An operator may choose the alarm colors for everything a series and a control
// can wear. An alarm then still has what no series and no control ever has.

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
afterEach(() => window.localStorage.clear())

/** The temperature is critical, the power above its warning limit, and the rest
 *  is in range. Both have been out of their limits before. */
function snapshot(i: number) {
  const base = snapshotAt(1_700_000_000_000 + i * 1000, 97)
  const out = i < 60 || i >= 160
  const gpu = {
    ...base.gpu,
    temperature_celsius: out ? 88 : 50,
    power_watts: out ? 255 : 100,
    power_limit_watts: 300,
  }
  return { ...base, gpu }
}
const SECONDS = 240

const PANELS: readonly (readonly [PanelType, readonly PanelForm[]])[] = [
  ['gpu-temperature', ['line', 'area', 'columns', 'gauge', 'level', 'figure', 'table']],
  ['gpu-power', ['line', 'area', 'columns', 'gauge', 'level']],
  ['cpu-utilization', ['line', 'level']],
  ['gpu-utilization', ['area', 'gauge']],
]

const CLEAR = 'rgba(0, 0, 0, 0)'
const fillOf = (element: Element) => getComputedStyle(element).backgroundColor
const strokeOf = (element: Element) => getComputedStyle(element).stroke

function hexOf(css: string): Hex {
  const [r, g, b] = css.match(/[\d.]+/g)!.map(Number)
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

/** The app with every panel above, each with all its series in `color`. */
async function open(theme: Theme, colors: DashboardColors, color: Hex) {
  window.localStorage.setItem('spark-dashboard:theme', theme)
  const panels = PANELS.flatMap(([type, forms]) => forms.map((form) => ({ type, form })))
  serveConfiguration({
    document: JSON.stringify({
      version: DASHBOARD_SCHEMA_VERSION,
      colors,
      pages: [
        {
          id: 'p',
          name: 'P',
          panels: panels.map(({ type, form }, i) => ({
            id: `${i}`,
            type,
            form,
            geometry: { x: (i % 4) * 3, y: Math.floor(i / 4) * 2, w: 3, h: 2 },
            colors: Object.fromEntries(
              panelDescription(type)!.series.map(({ id }) => [id, color]),
            ),
          })),
        },
      ],
    }),
  })
  render(<App />)
  await screen.findAllByRole('region')
  act(() => {
    const socket = MockWebSocket.instances.at(-1)!
    socket.connect()
    for (let i = 0; i < SECONDS; i++) socket.receive(JSON.stringify(snapshot(i)))
  })
  // Grounds change over 200 ms.
  await settled()
  return panels
}
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 400)))

describe.each(['day', 'night'] as const)('an alarm by %s', (theme) => {
  it.each(['#C0142C', '#EFA000'] as const)('stands out where everything is %s', async (color) => {
    const colors = { preset: 'linen', accent: color } as const
    const panels = await open(theme, colors, color)
    const { tokens } = resolveTheme(colors, theme)
    const worn = paint(resolveTheme(colors, theme), color).color

    const drawn = screen.getAllByRole('region')
    expect(drawn).toHaveLength(panels.length)
    drawn.forEach((panel, i) => {
      const { type, form } = panels[i]
      const at = `${type} as ${form}`
      const header = panel.querySelector('[data-panel-header]')!
      const critical = type === 'gpu-temperature'
      const warning = type === 'gpu-power'

      // A filled header, an icon and words: only a critical panel has the first.
      expect(fillOf(header) !== CLEAR, at).toBe(critical)
      expect(header.querySelectorAll('.fill-crit').length > 0, at).toBe(critical)
      expect(header.querySelectorAll('.fill-warn').length > 0, at).toBe(warning)
      expect(within(panel).queryAllByText(/^Critical/).length > 0, at).toBe(critical)
      expect(within(panel).queryAllByText(/^Above/).length > 0, at).toBe(warning)

      // A value on a plate, by day with an edge if it is amber.
      const plate = panel.querySelector('[data-state]')
      if (!critical && !warning) expect(plate, at).toBeNull()
      if (warning) {
        expect(fillOf(plate!), at).not.toBe(CLEAR)
        expect(getComputedStyle(plate!).boxShadow.includes('1.5px'), at).toBe(theme === 'day')
      }

      if (form === 'figure' || form === 'table') return
      const chart = panel.querySelector('svg[role="img"]')!
      const scale = form === 'level' || form === 'gauge'
      const wearing = [...chart.querySelectorAll('*')].filter((mark) =>
        [getComputedStyle(mark).fill, strokeOf(mark)].some(
          (css) => css.startsWith('rgb(') && hexOf(css) === worn,
        ),
      )
      // The fill of a scale has the color of a state instead.
      if (!scale || !(critical || warning)) {
        expect(wearing.length > 0, `${at} wears its panel's color`).toBe(true)
      }

      // The scale of a value in a state has an edge that no other has.
      const colored = [...chart.querySelectorAll('.fill-crit, .fill-warn')]
      if (scale) {
        expect(colored.length > 0, at).toBe(critical || warning)
        for (const mark of colored) expect(strokeOf(mark), at).not.toBe('none')
        return
      }
      // So has what is over a limit now, and what was over it before has none.
      const running = chart.querySelector('[data-marks] .fill-warn[d^="M"]')
      const ended = chart.querySelector('[data-marks] .opacity-75[d^="M"]')
      expect(running !== null, at).toBe(critical || warning)
      expect(ended !== null, at).toBe(critical || warning)
      if (running && ended) {
        expect(hexOf(strokeOf(running)), at).toBe(tokens.ink)
        expect(strokeOf(ended), at).toBe('none')
      }
    })

    expect(screen.getByRole('status')).toHaveTextContent(
      'GPU temperature critical. GPU power warning.',
    )
  })

  it.each(['#C0142C', '#EFA000', '#FF0000', '#FF8800'] as const)(
    'is the only thing filled in its color where the accent is %s',
    async (accent) => {
      const colors = { preset: 'linen', accent } as const
      await open(theme, colors, '#2E50C7')
      const { tokens } = resolveTheme(colors, theme)
      const expectNoAlarm = (control: Element) => {
        const { backgroundColor, boxShadow, borderColor } = getComputedStyle(control)
        const what = `${control.textContent}: ${backgroundColor}`
        for (const alarm of [tokens.crit, tokens.warn]) {
          expect(difference(hexOf(backgroundColor), alarm), what).toBeGreaterThanOrEqual(15)
        }
        // The accent is there all the same, as it was chosen.
        const drawn = [backgroundColor, boxShadow, borderColor]
          .flatMap((css) => css.match(/rgb\([^)]*\)/g) ?? [])
          .map(hexOf)
        expect(drawn, what).toContain(tokens.select)
      }

      expectNoAlarm(document.querySelector('[aria-current="page"]')!)
      await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
      await userEvent.click(screen.getAllByRole('button', { name: /^Configure/ })[0])
      await settled()
      expectNoAlarm(screen.getByRole('button', { name: 'Save layout' }))
      const chosen = screen.getAllByRole<HTMLInputElement>('radio').filter(({ checked }) => checked)
      expect(chosen.length).toBeGreaterThan(0)
      for (const option of chosen) expectNoAlarm(option.closest('label')!)

      await userEvent.hover(screen.getByRole('button', { name: 'Save layout' }))
      await settled()
      expectNoAlarm(screen.getByRole('button', { name: 'Save layout' }))
    },
  )

  it('leaves any other accent a fill', async () => {
    const colors = { preset: 'linen', accent: '#2E50C7' } as const
    await open(theme, colors, '#2E50C7')
    const tab = document.querySelector('[aria-current="page"]')!
    expect(hexOf(fillOf(tab))).toBe(resolveTheme(colors, theme).tokens.select)
  })
})
