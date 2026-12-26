import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
// For the type of `cdp()`, which the browser provider declares.
import type {} from '@vitest/browser-playwright'
import { cdp, page as browserPage } from 'vitest/browser'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '@/App'
import { serveConfiguration } from '@/test/configurationServer'
import { snapshotAt } from '@/test/snapshot'
import { MockWebSocket, substituteWebSocket } from '@/test/websocket'
import type { EngineSnapshot } from '@/types/metrics'
import '@/index.css'

// The popovers on a phone, in the styled app.
//
// Computed font sizes, what a scroll container clips and where a dialog lands
// are all questions for a real layout engine and the real stylesheet. What
// cannot be asserted here is iOS itself: Safari zooms the page when a field
// smaller than 16px takes focus, so the font size stands in for the zoom.

const PHONE = { width: 390, height: 844 }
/** What is left of a phone screen that is short, or half covered by a keyboard. */
const SHORT = { width: 390, height: 400 }
const SMALL = { width: 320, height: 568 }

const realWebSocket = globalThis.WebSocket
let restoreViewport = { width: 0, height: 0 }

beforeAll(() => {
  restoreViewport = { width: window.innerWidth, height: window.innerHeight }
  substituteWebSocket()
})

afterAll(async () => {
  globalThis.WebSocket = realWebSocket
  await browserPage.viewport(restoreViewport.width, restoreViewport.height)
})

beforeEach(() => {
  serveConfiguration()
  window.history.replaceState(null, '', '/')
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await touchScreen(false)
})

/** Whether the browser's main pointer is a finger, as on a phone or a tablet. */
async function touchScreen(enabled: boolean): Promise<void> {
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled })
  await vi.waitFor(() => expect(matchMedia('(pointer: coarse)').matches).toBe(enabled))
}

async function openApp(viewport: { width: number; height: number }): Promise<void> {
  await browserPage.viewport(viewport.width, viewport.height)
  render(<App />)
  await screen.findByRole('button', { name: 'Page config' })
}

const click = (name: string | RegExp) =>
  userEvent.click(screen.getAllByRole('button', { name })[0])

async function addPage(): Promise<void> {
  await click(/^Open menu/)
  await click('Add page')
}

const runningEngine = (endpoint: string): EngineSnapshot => ({
  engine_type: 'Vllm',
  endpoint,
  status: { type: 'Running' },
  model: null,
  metrics: null,
  retained_since: null,
  recent_requests: [],
  deployment_mode: 'Native',
})

/** Rotation is offered from two running engines up. */
function runTwoEngines(): void {
  const engines = ['http://a:8000', 'http://b:8000'].map(runningEngine)
  act(() => MockWebSocket.instances.at(-1)!.receive(JSON.stringify({ ...snapshotAt(1), engines })))
}

const fontSizes = () =>
  [...document.querySelectorAll('input:not([type=radio]), select')].map((field) =>
    parseFloat(getComputedStyle(field).fontSize),
  )

describe('a field on a touch screen', () => {
  it.each<[string, () => Promise<void>]>([
    ['in the new page dialog', addPage],
    ['in the page config', () => click('Page config')],
    [
      'in a panel’s settings',
      async () => {
        await click('Edit layout')
        await click(/^Configure /)
      },
    ],
  ])('is large enough that iOS does not zoom into it: %s', async (_, open) => {
    await touchScreen(true)
    await openApp(PHONE)
    const onThePage = fontSizes().length
    await open()

    const sizes = fontSizes()
    expect(sizes.length).toBeGreaterThan(onThePage)
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16)
  })

  it('leaves the bar above the panels on one line', async () => {
    await touchScreen(true)
    await openApp(SMALL)
    runTwoEngines()

    const rotate = screen.getByRole('combobox', { name: 'Engine rotation' }).getBoundingClientRect()
    const edit = screen.getByRole('button', { name: 'Edit layout' }).getBoundingClientRect()
    expect(rotate.bottom).toBeGreaterThan(edit.top)
  })

  it('opens the rotation choices from anywhere on the button', async () => {
    await touchScreen(true)
    await openApp(PHONE)
    runTwoEngines()
    const select = screen.getByRole('combobox', { name: 'Engine rotation' })

    const expectSelectEverywhere = (label: string, value: string) => {
      const button = screen.getByTitle(/following engine panels/i)
      const box = button.getBoundingClientRect()
      const middle = (element: Element) => {
        const at = element.getBoundingClientRect()
        return [at.left + at.width / 2, at.top + at.height / 2]
      }
      const [x, y] = middle(button)
      const points = {
        label: middle(within(button).getByText(label)),
        value: middle(within(button).getByText(value, { selector: 'span' })),
        left: [box.left + 0.5, y],
        right: [box.right - 0.5, y],
        top: [x, box.top + 0.5],
        bottom: [x, box.bottom - 0.5],
      }
      const missed = Object.entries(points)
        .filter(([, [left, top]]) => document.elementFromPoint(left, top) !== select)
        .map(([name]) => name)
      expect(missed).toEqual([])
    }

    expectSelectEverywhere('Rotate', 'Off')
    await userEvent.selectOptions(select, '10 s')
    expectSelectEverywhere('Rotating', '10 s')
  })

  it('keeps its small size where the pointer is a mouse', async () => {
    await openApp({ width: 1280, height: 800 })
    await click('Page config')

    expect(getComputedStyle(screen.getByRole('textbox', { name: 'Page name' })).fontSize).toBe(
      '11px',
    )
  })
})

describe('a popover on a phone', () => {
  it.each([
    ['a short one', SHORT],
    ['a small one', SMALL],
  ])('keeps the page config on screen and all of it in reach: %s', async (_, viewport) => {
    await openApp(viewport)
    await click('Page config')

    const box = screen.getByRole('region', { name: 'Page configuration' }).getBoundingClientRect()
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(viewport.width)
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.bottom).toBeLessThanOrEqual(viewport.height)

    // The last control scrolls into view inside the popover. Before, the app
    // around it scrolled instead, header and all, with no way to scroll back.
    const last = screen.getByRole('button', { name: 'Reset dashboard' })
    last.focus()
    const at = last.getBoundingClientRect()
    expect(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)).toBe(last)
    expect(screen.getByRole('banner').getBoundingClientRect().top).toBe(0)
  })

  it('has the new page name on screen by the time it takes focus', async () => {
    await openApp(PHONE)
    const focusedAt: number[] = []
    const record = (event: FocusEvent) => {
      if (event.target instanceof HTMLInputElement) {
        focusedAt.push(event.target.getBoundingClientRect().bottom)
      }
    }
    document.addEventListener('focusin', record)
    await addPage()
    document.removeEventListener('focusin', record)

    expect(focusedAt).toHaveLength(1)
    expect(focusedAt[0]).toBeLessThanOrEqual(PHONE.height)
  })
})
