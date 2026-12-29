import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
// For the type of `cdp()`, which the browser provider declares.
import type {} from '@vitest/browser-playwright'
import { cdp, page as browserPage } from 'vitest/browser'
import { act, render, screen } from '@testing-library/react'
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
  await screen.findByRole('button', { name: viewport.width > 640 ? 'Page config' : 'Open menu' })
}

const click = (name: string | RegExp) =>
  userEvent.click(screen.getAllByRole('button', { name })[0])

/** A button that is in the phone's menu. */
async function clickInMenu(name: string): Promise<void> {
  await click('Open menu')
  await click(name)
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
    ['in the new page dialog', () => clickInMenu('Add page')],
    ['in the page config', () => clickInMenu('Page config')],
    [
      'in a panel’s settings',
      async () => {
        await clickInMenu('Edit layout')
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

  it('is as tall as a thumb needs, and so is every row of the menu', async () => {
    await touchScreen(true)
    await openApp(PHONE)
    runTwoEngines()
    await click('Open menu')

    const menu = document.getElementById(
      screen.getByRole('button', { name: 'Close menu' }).getAttribute('aria-controls')!,
    )!
    const controls = [...menu.querySelectorAll('a, button, select')]
    expect(controls.length).toBeGreaterThan(4)
    for (const control of controls) {
      expect(control.getBoundingClientRect().height, control.textContent!).toBeGreaterThanOrEqual(44)
    }
  })

  it('keeps its small size where the pointer is a mouse', async () => {
    await openApp({ width: 1280, height: 800 })
    await click('Page config')

    expect(getComputedStyle(screen.getByRole('textbox', { name: 'Page name' })).fontSize).toBe(
      '14px',
    )
  })
})

describe('a popover on a phone', () => {
  it.each([
    ['a short one', SHORT],
    ['a small one', SMALL],
  ])('keeps the page config on screen and all of it in reach: %s', async (_, viewport) => {
    await openApp(viewport)
    await clickInMenu('Page config')

    const box = screen.getByRole('dialog', { name: 'Page configuration' }).getBoundingClientRect()
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(viewport.width)
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.bottom).toBeLessThanOrEqual(viewport.height)

    // The last control scrolls into view inside the popover, and the header
    // stays where it is.
    const last = screen.getByRole('button', { name: 'Reset dashboard' })
    last.focus()
    const at = last.getBoundingClientRect()
    expect(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)).toBe(last)
    expect(screen.getByRole('banner').getBoundingClientRect().top).toBe(0)
  })

  // The only way to remove a panel on most phones, whose headers have no bin.
  it.each([
    ['a phone', PHONE],
    ['a small one', SMALL],
  ])('shows Remove panel without scrolling for it, and hides no field under it: %s', async (_, viewport) => {
    await openApp(viewport)
    await clickInMenu('Edit layout')
    await click('Configure Latency')

    const settings = screen.getByRole('dialog', { name: 'Latency settings' })
    expect(settings.scrollHeight).toBeGreaterThan(settings.clientHeight)
    const hit = (control: Element) => {
      const { left, top, width, height } = control.getBoundingClientRect()
      return control.contains(document.elementFromPoint(left + width / 2, top + height / 2))
    }
    const remove = screen.getByRole('button', { name: 'Remove panel' })
    expect(hit(remove)).toBe(true)
    // Nothing scrolls by below its row.
    const row = remove.parentElement!.getBoundingClientRect()
    expect(row.bottom).toBeCloseTo(settings.getBoundingClientRect().bottom - settings.clientTop, 0)

    for (const field of settings.querySelectorAll<HTMLElement>('input, select, button')) {
      field.focus()
      expect(hit(field), field.ariaLabel ?? field.textContent).toBe(true)
    }
    settings.scrollTop = settings.scrollHeight
    expect(hit(remove)).toBe(true)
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
    await clickInMenu('Add page')
    document.removeEventListener('focusin', record)

    expect(focusedAt).toHaveLength(1)
    expect(focusedAt[0]).toBeLessThanOrEqual(PHONE.height)
  })
})
