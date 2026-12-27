import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '@/App'
import { DEFAULT_PRESET, PRESET_IDS, PRESETS } from '@/lib/color/presets'
import { serveConfiguration } from '@/test/configurationServer'
import { snapshotAt } from '@/test/snapshot'
import { MockWebSocket, substituteWebSocket } from '@/test/websocket'
import '@/index.css'

// Picking colors in the styled app: that the page stays in view behind the
// dialog, that everything in it can be reached, and that the page's own computed
// colors follow. What the dialog does is `App.colors.test.tsx`.

const OTHER = PRESET_IDS.find((id) => id !== DEFAULT_PRESET)!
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
afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('style')
})

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }))
const dialog = () => screen.getByRole('dialog', { name: 'Colors' })

async function openApp(width: number, height: number) {
  await browserPage.viewport(width, height)
  render(<App />)
  await screen.findByRole('button', { name: width > 640 ? 'Colors' : 'Open menu' })
  act(() => MockWebSocket.instances.at(-1)!.receive(JSON.stringify(snapshotAt(1000))))
}

async function openColors(width: number, height: number) {
  await openApp(width, height)
  if (width <= 640) await click('Open menu')
  await click('Colors')
}

/** Every control of `root` comes into view and is what a press there lands on. */
function expectReachable(root: HTMLElement, least: number) {
  for (const control of root.querySelectorAll<HTMLElement>('button, input')) {
    control.scrollIntoView({ block: 'nearest' })
    const box = control.getBoundingClientRect()
    const name = control.getAttribute('aria-label') ?? control.textContent!
    expect(control.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)), name).toBe(true)
    // A checkbox is pressed by its row.
    const target = control.closest('label') ?? control
    expect(target.getBoundingClientRect().height, name).toBeGreaterThanOrEqual(least)
  }
}

describe('the Colors dialog', () => {
  it.each([
    ['a desktop', 1280, 800, 28, 0.7],
    ['a phone', 390, 844, 44, 0.4],
    ['a small phone', 320, 568, 44, 0.4],
  ])('leaves the page in view and has all of itself in reach on %s', async (_, width, height, least, share) => {
    await openColors(width, height)
    // Also with everything open in it that can be.
    await click(/^Series color 1/)
    const box = dialog().getBoundingClientRect()
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(width)
    expect(box.bottom).toBeLessThanOrEqual(height)
    expect(1 - (box.width * box.height) / (width * height)).toBeGreaterThanOrEqual(share)
    expect(dialog().querySelector('.overflow-y-auto')!.scrollWidth).toBeLessThanOrEqual(box.width)

    expectReachable(dialog(), least)
  })

  it.each([
    [1280, 800, 32],
    [320, 568, 44],
  ])('asks in the place of its other buttons at %i × %i', async (width, height, least) => {
    await openColors(width, height)
    const accent = screen.getByRole('textbox', { name: 'Accent, hex' })
    await userEvent.clear(accent)
    await userEvent.type(accent, '#0A8F6C')
    await userEvent.keyboard('{Escape}')
    const question = screen.getByRole('group', { name: 'Confirm discard' })
    expectReachable(question, least)
    expect(question.getBoundingClientRect().right).toBeLessThanOrEqual(width)
    expect(screen.queryByRole('button', { name: 'Save colors' })).toBeNull()

    await click('Keep editing')
    expect(screen.getByRole('button', { name: 'Save colors' })).toBeVisible()
  })

  it('lets the last panel scroll clear of it on a phone', async () => {
    await openColors(390, 844)
    const panels = [...document.querySelectorAll('main section')]
    const last = panels.reduce((a, b) =>
      a.getBoundingClientRect().bottom > b.getBoundingClientRect().bottom ? a : b,
    )
    const scroller = document.querySelector('main')!.parentElement!
    scroller.scrollTop = scroller.scrollHeight
    expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(dialog().getBoundingClientRect().top)
  })

  it('shows a preset on the page, and takes it away again', async () => {
    await openColors(1280, 800)
    const ground = () => getComputedStyle(document.body).backgroundColor
    const before = ground()
    await userEvent.click(within(dialog()).getByRole('radio', { name: PRESETS[OTHER].name }))
    await waitFor(() => expect(ground()).not.toBe(before))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(ground()).toBe(before))
  })
})

describe('the color of a series in a panel’s settings', () => {
  it.each([
    [1280, 800, 28],
    [390, 844, 44],
  ])('has all of itself in reach at %i × %i', async (width, height, least) => {
    await openApp(width, height)
    if (width <= 640) await click('Open menu')
    await click('Edit layout')
    await click('Configure Network')
    await click(/^Color of RX/)
    const editor = screen.getByRole('group', { name: 'Color of RX' })
    const settings = screen.getByRole('dialog', { name: 'Network settings' })
    expect(settings.scrollWidth).toBeLessThanOrEqual(settings.getBoundingClientRect().width)
    expectReachable(editor, least)
  })
})
