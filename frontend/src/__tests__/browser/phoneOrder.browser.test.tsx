import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cdp, page as browserPage, userEvent } from 'vitest/browser'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import App from '@/App'
import { DASHBOARD_SCHEMA_VERSION } from '@/lib/dashboard/schema'
import { configurationWrites, serveConfiguration, type FetchMock } from '@/test/configurationServer'
import { dragMouse, finger } from '@/test/finger'
import { snapshotAt } from '@/test/snapshot'
import { MockWebSocket, substituteWebSocket } from '@/test/websocket'
import type { EngineSnapshot } from '@/types/metrics'
import '@/index.css'

// Rearranging the panels on a phone, in the styled app with real touches.
//
// Whether a swipe scrolls or drags is the browser's decision as much as the
// app's, and where a panel is drawn, what is under a finger and how far the page
// has scrolled are layout. What the edits come to in the document is
// `App.stackedEditing.test.tsx`.

const PHONE = { width: 390, height: 844 }
const realWebSocket = globalThis.WebSocket
let restoreViewport = { width: 0, height: 0 }
let fetchMock: FetchMock

/** Stored densely, as this build writes it, so a save can be compared whole. */
const panel = (id: string, type: string, x: number, y: number, w: number, h: number) => ({
  id,
  type,
  geometry: { x, y, w, h },
  binding: { kind: 'follow' },
  window: '5m',
})
/** Low and tall panels, stored out of reading order, as edits leave a page. */
const PANELS = [
  panel('disk', 'disk-io', 0, 5, 12, 2),
  panel('cpu', 'cpu-utilization', 0, 0, 6, 3),
  panel('latency', 'engine-latency', 6, 0, 6, 3),
  panel('clock', 'gpu-clock', 0, 3, 6, 1),
  panel('mem', 'memory', 6, 3, 6, 2),
  panel('net', 'network-io', 0, 7, 12, 1),
]
const READING = ['cpu', 'latency', 'clock', 'mem', 'disk', 'net']

beforeAll(() => {
  restoreViewport = { width: window.innerWidth, height: window.innerHeight }
  substituteWebSocket()
})

afterAll(async () => {
  globalThis.WebSocket = realWebSocket
  await browserPage.viewport(restoreViewport.width, restoreViewport.height)
})

beforeEach(async () => {
  await browserPage.viewport(PHONE.width, PHONE.height)
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: true })
  window.history.replaceState(null, '', '/pages/watch')
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await cdp().send('Emulation.setEmulatedMedia', { features: [] })
})

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const items = () => [...document.querySelectorAll<HTMLElement>('.grid-stack > .grid-stack-item')]
const item = (id: string) => items().find((el) => el.getAttribute('gs-id') === id)!
const box = (id: string) => item(id).getBoundingClientRect()
/** What scrolls on a phone: the app under its header. */
const scroller = () => document.querySelector<HTMLElement>('.h-dvh')!

/** The panels as they are drawn from top to bottom, which has to be the order
 *  they are tabbed through in as well. */
function drawn(): string[] {
  const inDocument = items().map((el) => el.getAttribute('gs-id')!)
  const fromTop = [...inDocument].sort((a, b) => box(a).top - box(b).top)
  expect(fromTop).toEqual(inDocument)
  return fromTop
}

async function openPage(panels = PANELS): Promise<void> {
  render(<App />)
  await waitFor(() => expect(items()).toHaveLength(panels.length))
}

function storePage(phoneOrder?: string[], panels = PANELS): void {
  fetchMock = serveConfiguration({
    document: JSON.stringify({
      version: DASHBOARD_SCHEMA_VERSION,
      pages: [{ id: 'watch', name: 'Watch', phoneOrder, panels }],
    }),
  })
}

async function editPage(phoneOrder?: string[]): Promise<void> {
  storePage(phoneOrder)
  await openPage()
  await editLayout()
}

async function editLayout(): Promise<void> {
  await userEvent.click(button('Open menu'))
  await userEvent.click(button('Edit layout'))
}

/** Where a finger takes hold of a panel: its title. */
function titleOf(id: string) {
  const { left, top } = item(id).querySelector('h3')!.getBoundingClientRect()
  return { x: left + 30, y: top + 9 }
}
/** The middle of a button, where a thumb comes down on it. */
function middleOf(name: string) {
  const { left, top, width, height } = button(name).getBoundingClientRect()
  return { x: left + width / 2, y: top + height / 2 }
}
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const below = ({ x, y }: { x: number; y: number }, by: number) => ({ x, y: y + by })

/** Rests a finger on a panel's title until it is picked up. */
async function pickUp(id: string) {
  const at = titleOf(id)
  await finger.down(at)
  await finger.rest()
  expect(item(id)).toHaveAttribute('data-held')
  return at
}

/** Nothing is under way, and nothing is left of a drag. */
async function settled(): Promise<void> {
  await waitFor(() => {
    for (const el of items()) {
      expect(el.getAnimations()).toEqual([])
      expect(el.style.transform).toBe('')
    }
  })
  expect(document.querySelector('[data-held], [data-dragging]')).toBeNull()
}

const savedPage = async () => {
  await userEvent.click(button('Save layout'))
  await waitFor(() => expect(configurationWrites(fetchMock)).toHaveLength(1))
  return JSON.parse(configurationWrites(fetchMock)[0]).pages[0]
}

describe('a panel held by its header', () => {
  it('goes where it is dragged, is saved there, and leaves the desktop as it was', async () => {
    await editPage()
    const start = await pickUp('latency')

    // Its lower edge past the middle of the low panel under it.
    const end = below(start, 100)
    await finger.move(start, end)
    await waitFor(() => expect(box('latency').top - box('cpu').bottom).toBeCloseTo(106, 0))
    // That one has moved up into the room it left, while the finger is down.
    await waitFor(() => expect(box('clock').top - box('cpu').bottom).toBeCloseTo(6, 0))

    await finger.up()
    await settled()
    const moved = ['cpu', 'clock', 'latency', 'mem', 'disk', 'net']
    expect(drawn()).toEqual(moved)

    expect(await savedPage()).toEqual({
      id: 'watch',
      name: 'Watch',
      phoneOrder: moved,
      panels: PANELS,
    })

    cleanup()
    await openPage()
    expect(drawn()).toEqual(moved)
    await browserPage.viewport(1280, 800)
    await waitFor(() => {
      expect(box('latency').left).toBeCloseTo(box('cpu').right, 0)
      expect(box('latency').top).toBe(box('cpu').top)
      expect(items().map((el) => el.getAttribute('gs-id'))).toEqual(READING)
    })
  })

  it('is not picked up by a quick swipe, which scrolls the page', async () => {
    await editPage()
    const start = titleOf('mem')

    await finger.down(start)
    await finger.move(start, below(start, -300))
    expect(document.querySelector('[data-held]')).toBeNull()
    await finger.up()

    await waitFor(() => expect(scroller().scrollTop).toBeGreaterThan(200))
    expect(drawn()).toEqual(READING)
  })

  it('follows a mouse at once, as on the desktop grid', async () => {
    await editPage()
    const start = titleOf('latency')
    await dragMouse(start, below(start, 100))
    await settled()

    expect(drawn()).toEqual(['cpu', 'clock', 'latency', 'mem', 'disk', 'net'])
  })

  it('scrolls the page near its lower edge, and lands beyond what was in view', async () => {
    await editPage()
    expect(box('net').top).toBeGreaterThan(PHONE.height)
    const start = await pickUp('cpu')
    // Picked up right under the edit bar, it does not scroll by itself.
    expect(scroller().scrollTop).toBe(0)

    const edge = { x: start.x, y: PHONE.height - 10 }
    await finger.move(start, edge)
    const bottom = () => scroller().scrollHeight - scroller().clientHeight
    await waitFor(() => expect(scroller().scrollTop).toBeCloseTo(bottom(), 0), { timeout: 4000 })
    // And no further than the page has something to show.
    expect(box('cpu').bottom).toBeLessThanOrEqual(PHONE.height)
    await finger.up()
    await settled()

    expect(drawn()).toEqual([...READING.slice(1), 'cpu'])
  })

  it('scrolls the page near the edit bar, not under it', async () => {
    await editPage()
    scroller().scrollTop = scroller().scrollHeight
    const start = await pickUp('net')
    const bar = screen.getByRole('banner').getBoundingClientRect().bottom

    await finger.move(start, { x: start.x, y: bar + 5 })
    await waitFor(() => expect(scroller().scrollTop).toBe(0), { timeout: 4000 })
    await finger.up()
    await settled()

    expect(drawn()).toEqual(['net', ...READING.slice(0, -1)])
  })

  it('scrolls the page as near to an edit bar that is taller, as on a small phone', async () => {
    await browserPage.viewport(320, 700)
    await editPage()
    const bar = screen.getByRole('banner').getBoundingClientRect().bottom
    expect(bar).toBeGreaterThan(150)
    scroller().scrollTop = scroller().scrollHeight
    const start = await pickUp('net')

    // Well clear of the bar, as far as at 390 px the page scrolls at half speed.
    await finger.move(start, { x: start.x, y: bar + 45 })
    await waitFor(() => expect(scroller().scrollTop).toBe(0), { timeout: 4000 })
    await finger.up()
  })

  it('is let be when it leaves the page before it is picked up', async () => {
    // Wide enough for the header to have a bin.
    await browserPage.viewport(600, 844)
    await editPage()
    button('Remove Latency').focus()
    await finger.down(titleOf('latency'))
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(items()).toHaveLength(PANELS.length - 1))
    await finger.rest()

    expect(document.querySelector('[data-held], [data-dragging]')).toBeNull()
    await finger.up()
    // And the next one can be moved.
    const start = await pickUp('cpu')
    await finger.move(start, below(start, 100))
    await finger.up()
    await settled()
    expect(drawn()).toEqual(['clock', 'cpu', 'mem', 'disk', 'net'])
  })

  it('stays under the finger when an alarm comes in above the column', async () => {
    await editPage()
    const start = await pickUp('latency')
    const end = below(start, 60)
    await finger.move(start, end)
    await waitFor(() => expect(titleOf('latency').y).toBeCloseTo(end.y, 0))

    const column = document.querySelector<HTMLElement>('.grid-stack')!
    column.style.marginTop = '55px'
    await waitFor(() => expect(titleOf('latency').y).toBeCloseTo(end.y, 0))
    await finger.up()
  })

  it.each<[string, (at: { x: number; y: number }) => Promise<unknown>]>([
    ['a second finger', (at) => finger.second(at, { x: 200, y: 700 })],
    ['the system taking the touch', () => finger.taken()],
    ['Escape', () => userEvent.keyboard('{Escape}')],
  ])('goes back where it was at %s', async (_, interrupt) => {
    await editPage()
    const start = await pickUp('latency')
    const end = below(start, 300)
    await finger.move(start, end)

    await interrupt(end)
    await settled()
    expect(drawn()).toEqual(READING)

    // The finger that is still down moves nothing any more.
    if (_ !== 'the system taking the touch') await finger.up()
    await userEvent.click(button('Discard'))
    expect(button('Open menu')).toBeTruthy()
  })

  it('leaves its own buttons to be pressed, however long', async () => {
    await editPage()
    const { left, top } = button('Configure Latency').getBoundingClientRect()

    await finger.down({ x: left + 22, y: top + 22 })
    await finger.rest()
    expect(document.querySelector('[data-held]')).toBeNull()
    await finger.up()

    await waitFor(() => screen.getByRole('dialog', { name: 'Latency settings' }))
  })

  it('brings up no menu and selects no text', async () => {
    await editPage()
    await pickUp('latency')

    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    item('latency').querySelector('h3')!.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)
    expect(getComputedStyle(item('latency').querySelector('h3')!).userSelect).toBe('none')
    expect(String(getSelection())).toBe('')
    await finger.up()
  })

  it('does not move while the page is only being read', async () => {
    await editPage()
    await userEvent.click(button('Discard'))
    const start = titleOf('latency')
    await finger.down(start)
    await finger.rest()

    expect(document.querySelector('[data-held]')).toBeNull()
    await finger.up()
  })
})

describe('the buttons that move a panel', () => {
  it('are as large as a thumb needs, and leave the titles whole', async () => {
    for (const width of [390, 360, 320]) {
      await browserPage.viewport(width, 700)
      await editPage()

      for (const frame of screen.getAllByRole('region')) {
        const name = frame.getAttribute('aria-label')!
        for (const target of within(frame).getAllByRole('button')) {
          const { width: w, height: h, left, top } = target.getBoundingClientRect()
          expect(Math.min(w, h), `${target.ariaLabel} at ${width}`).toBeGreaterThanOrEqual(44)
          // All of it is in the frame, which clips.
          expect(top).toBeGreaterThanOrEqual(frame.getBoundingClientRect().top)
          expect(left + w).toBeLessThanOrEqual(frame.getBoundingClientRect().right)
        }
        const title = within(frame).getByRole('heading', { name })
        expect(title.scrollWidth, `${name} at ${width}`).toBeLessThanOrEqual(title.clientWidth)
      }
      cleanup()
    }
  })

  it('move it one place and stay under the finger, with the focus', async () => {
    // Low enough for the page to scroll as far as three presses take the panel.
    await browserPage.viewport(PHONE.width, 600)
    await editPage()
    const down = () => button('Move CPU utilization down')
    const at = down().getBoundingClientRect()

    for (const place of [1, 2, 3]) {
      // The same spot each time: what is under it is what a second tap hits.
      const tapped = document.elementFromPoint(at.left + 22, at.top + 22)!.closest('button')!
      await userEvent.click(tapped)
      expect(down()).toHaveFocus()
      // A panel that leaves the finger is still drawn under it as it sets off.
      await settled()
      expect(down().getBoundingClientRect().top).toBeCloseTo(at.top, 0)
      expect(drawn().indexOf('cpu')).toBe(place)
    }
  })

  // At either end the page cannot scroll with the panel, and other panels come
  // under the thumb. The two that change places are as high as each other.
  const ENDS: [string, { stored: string[]; move: string; back: string; moved: string[] }][] = [
    [
      'top',
      {
        stored: ['cpu', 'disk', 'mem', 'latency', 'clock', 'net'],
        move: 'Move Memory up',
        back: 'Move Disk I/O up',
        moved: ['cpu', 'mem', 'disk', 'latency', 'clock', 'net'],
      },
    ],
    [
      'bottom',
      {
        stored: ['cpu', 'latency', 'clock', 'net', 'mem', 'disk'],
        move: 'Move Memory down',
        back: 'Move Disk I/O down',
        moved: ['cpu', 'latency', 'clock', 'net', 'disk', 'mem'],
      },
    ],
  ]

  it.each(ENDS)(
    'take a run of taps at the %s of the page for the panel it began on',
    async (end, { stored, move, back, moved }) => {
      await editPage(stored)
      scroller().scrollTop = end === 'top' ? 0 : scroller().scrollHeight
      const thumb = middleOf(move)

      // Longer than the wait after one tap, so each tap has to count for the next.
      for (let taps = 0; taps < 6; taps++) {
        await finger.tap(thumb)
        await pause(150)
      }
      await settled()
      expect(drawn()).toEqual(moved)
      // The arrow of another panel is under the thumb by now.
      expect(middleOf(back).y).toBeCloseTo(thumb.y, 0)

      // Another tap in the same place is meant for that one.
      await pause(600)
      await finger.tap(thumb)
      await waitFor(() => expect(drawn()).toEqual(stored))
    },
  )

  it('open no settings when the run ends on the body of a panel', async () => {
    await editPage()
    const thumb = middleOf('Move Latency up')
    for (let taps = 0; taps < 5; taps++) {
      await finger.tap(thumb)
      await pause(150)
      expect(screen.queryByRole('dialog')).toBeNull()
    }
    await settled()

    expect(drawn()).toEqual(['latency', 'cpu', 'clock', 'mem', 'disk', 'net'])
    expect(document.elementFromPoint(thumb.x, thumb.y)!.closest('button')).toBeNull()

    // Two taps that are meant for the panel still open them.
    await pause(600)
    await finger.tap(thumb)
    await pause(100)
    await finger.tap(thumb)
    await waitFor(() => screen.getByRole('dialog', { name: 'Latency settings' }))
  })

  it('answer the keyboard at once, whichever panel it goes to', async () => {
    await editPage(['cpu', 'disk', 'mem', 'latency', 'clock', 'net'])
    await finger.tap(middleOf('Move Memory up'))
    await waitFor(() => expect(drawn()[1]).toBe('mem'))
    button('Move Disk I/O up').focus()
    await userEvent.keyboard('{Enter}')
    await settled()

    expect(drawn()).toEqual(['cpu', 'disk', 'mem', 'latency', 'clock', 'net'])
  })

  it('leave their own panel in place when a tap does not focus them, as in Safari', async () => {
    await editPage()
    const up = button('Move Memory up')
    up.addEventListener('mousedown', (event) => event.preventDefault())
    const taken: Node[] = []
    const observer = new MutationObserver((changes) => {
      for (const { removedNodes } of changes) taken.push(...removedNodes)
    })
    observer.observe(document.querySelector('.grid-stack')!, { childList: true })
    await userEvent.click(up)
    await settled()
    observer.disconnect()

    expect(up).not.toHaveFocus()
    expect(drawn()).toEqual(['cpu', 'latency', 'mem', 'clock', 'disk', 'net'])
    expect(taken).toContain(item('clock'))
    expect(taken).not.toContain(item('mem'))
  })

  it('keep the focus at the end of the column, where they do no more', async () => {
    await editPage()
    const up = button('Move Latency up')
    up.focus()
    await userEvent.keyboard('{Enter}')
    await settled()
    expect(drawn()[0]).toBe('latency')
    expect(up).toHaveFocus()
    expect(up).toHaveAttribute('aria-disabled', 'true')

    await userEvent.keyboard('{Enter}')
    expect(drawn()[0]).toBe('latency')
    expect(up).toHaveFocus()
  })
})

describe('a panel with one value', () => {
  const ONE_VALUE = [
    panel('util', 'gpu-utilization', 0, 0, 4, 2),
    panel('temp', 'gpu-temperature', 4, 0, 4, 2),
    panel('clock', 'gpu-clock', 8, 0, 4, 2),
    panel('cores', 'cpu-cores', 0, 2, 4, 2),
    panel('cpu', 'cpu-utilization', 4, 2, 4, 2),
    panel('mem', 'memory', 8, 2, 4, 2),
  ]
  const GB = 1024 ** 3
  const sample = () => {
    const { gpu, memory, ...rest } = snapshotAt(Date.now(), 63)
    return {
      ...rest,
      gpu: { ...gpu, clock_graphics_mhz: 2418 },
      cpu: {
        name: 'CPU',
        aggregate_percent: 25,
        per_core: Array.from({ length: 20 }, (_, id) => ({ id, usage_percent: 5 * id })),
      },
      memory: {
        ...memory,
        total_bytes: 122 * GB,
        display_total_bytes: 128 * GB,
        used_bytes: 71 * GB,
        available_bytes: 51 * GB,
        is_unified: true,
      },
    }
  }
  const values = () =>
    screen
      .getAllByRole('region')
      .map((frame) => [
        frame.ariaLabel,
        frame.querySelector('[data-panel-header] b')?.textContent ?? null,
      ])

  // The last two are the narrowest that has a bin as well, and a wide one.
  it.each([390, 412, 426, 600])('keeps it beside its buttons at %i px', async (width) => {
    await browserPage.viewport(width, 844)
    storePage(undefined, ONE_VALUE)
    await openPage(ONE_VALUE)
    act(() => MockWebSocket.instances.at(-1)!.receive(JSON.stringify(sample())))
    await waitFor(() => expect(values().map(([, value]) => value)).not.toContain(null))
    const read = values()

    await editLayout()
    expect(values()).toEqual(read)
  })
})

describe('a panel that changes places', () => {
  const moving = () => items().filter((el) => el.getAnimations().length > 0).length

  it('is seen to go there, and the ones it passes too', async () => {
    await editPage()
    await userEvent.click(button('Move Disk I/O up'))

    expect(moving()).toBeGreaterThan(0)
    await settled()
  })

  it('is there at once for an operator who asked for less motion', async () => {
    await cdp().send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    })
    await editPage()
    await userEvent.click(button('Move Disk I/O up'))

    expect(moving()).toBe(0)
    expect(drawn()).toEqual(['cpu', 'latency', 'clock', 'disk', 'mem', 'net'])
  })
})

// The engine sorts the elements by their cells whenever a panel comes or goes.
describe('a phone order when panels come and go', () => {
  const STORED = ['net', 'disk', 'cpu', 'mem', 'latency', 'clock']

  it('holds for a panel that is removed, put back, and added', async () => {
    await editPage(STORED)
    await userEvent.click(button('Configure Memory'))
    await userEvent.click(button('Remove panel'))
    await waitFor(() => expect(drawn()).toEqual(['net', 'disk', 'cpu', 'latency', 'clock']))

    await userEvent.click(button('Undo'))
    await waitFor(() => expect(drawn()).toEqual(STORED))

    // One in the cells of another, right after CPU utilization on a desktop.
    await userEvent.click(button('Configure Latency'))
    await userEvent.click(button('Remove panel'))
    await userEvent.click(button('Add panel'))
    const palette = screen.getByRole('dialog', { name: 'Panel palette' })
    await userEvent.click(within(palette).getByRole('button', { name: 'GPU power' }))
    await waitFor(() =>
      expect(drawn()).toEqual(['net', 'disk', 'cpu', 'gpu-power', 'mem', 'clock']),
    )

    // The buttons go by the order that is seen.
    await userEvent.click(button('Move GPU power up'))
    await settled()
    const moved = ['net', 'disk', 'gpu-power', 'cpu', 'mem', 'clock']
    expect(drawn()).toEqual(moved)
    expect((await savedPage()).phoneOrder).toEqual(moved)
  })
})

// Safari has no moveBefore(), and an element it takes out loses its scroll.
describe.each(['with', 'without'])('a log in the column, %s moveBefore()', (has) => {
  const WITH_LOG = [...PANELS.slice(0, -1), panel('log', 'logs', 0, 7, 12, 1)]
  const native = Object.getOwnPropertyDescriptor(Element.prototype, 'moveBefore')!

  beforeEach(() => {
    if (has === 'without') Reflect.deleteProperty(Element.prototype, 'moveBefore')
  })
  afterEach(() => {
    Object.defineProperty(Element.prototype, 'moveBefore', native)
  })

  it('stays at the lines it was scrolled to when panels move, go and come back', async () => {
    MockWebSocket.instances = []
    storePage(['cpu', 'log', 'latency', 'clock', 'mem', 'disk'], WITH_LOG)
    await openPage(WITH_LOG)
    const engine = {
      engine_type: 'Vllm',
      endpoint: 'http://localhost:8000',
      status: { type: 'Running' },
      model: null,
      metrics: null,
      retained_since: null,
      recent_requests: [],
      deployment_mode: 'Native',
    } satisfies EngineSnapshot
    const socket = (path: string) => MockWebSocket.instances.find(({ url }) => url.includes(path))!
    act(() =>
      MockWebSocket.instances
        .at(-1)!
        .receive(JSON.stringify({ ...snapshotAt(1000), engines: [engine] })),
    )
    await waitFor(() => expect(socket('/ws/logs')).toBeTruthy())
    act(() => {
      socket('/ws/logs').connect()
      for (let line = 0; line < 200; line++) socket('/ws/logs').receive(`line ${line}`)
    })
    const lines = await screen.findByRole('group', { name: 'Log lines' })
    lines.scrollTop = 1600
    await editLayout()
    expect(lines.scrollTop).toBe(1600)

    // It is the log that goes round the panel with the focus.
    await userEvent.click(button('Move CPU utilization down'))
    await settled()
    expect(drawn().slice(0, 2)).toEqual(['log', 'cpu'])
    expect(lines.scrollTop).toBe(1600)

    await userEvent.click(button('Configure Memory'))
    await userEvent.click(button('Remove panel'))
    await waitFor(() => expect(items()).toHaveLength(WITH_LOG.length - 1))
    await userEvent.click(button('Undo'))
    await waitFor(() => expect(items()).toHaveLength(WITH_LOG.length))
    expect(drawn()).toEqual(['log', 'cpu', 'latency', 'clock', 'mem', 'disk'])
    expect(lines.scrollTop).toBe(1600)
  })
})

describe('an order the operator discards', () => {
  it('is gone from the page and was never stored', async () => {
    const stored = ['net', ...READING.slice(0, -1)]
    await editPage(stored)
    expect(drawn()).toEqual(stored)
    await userEvent.click(button('Move Network down'))
    await settled()

    await userEvent.click(button('Discard'))
    await userEvent.click(button('Discard changes'))

    expect(drawn()).toEqual(stored)
    expect(configurationWrites(fetchMock)).toEqual([])
  })
})
