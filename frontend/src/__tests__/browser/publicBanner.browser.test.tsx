import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { page as browserPage, userEvent } from 'vitest/browser'
import { screen, waitFor } from '@testing-library/react'
import { DASHBOARD_SCHEMA_VERSION } from '@/lib/dashboard/schema'
import { serveConfiguration } from '@/test/configurationServer'
import { renderSite } from '@/test/renderSite'
import { substituteWebSocket } from '@/test/websocket'
import '@/index.css'

// The banner of the public dashboard on a phone, where the page scrolls under
// the header. What it says is `App.publicEditor.test.tsx`.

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

beforeEach(async () => {
  await browserPage.viewport(390, 844)
  const panels = ['cpu-utilization', 'memory', 'disk-io', 'network-io', 'gpu-power'].map(
    (type, index) => ({ id: type, type, geometry: { x: 0, y: index, w: 3, h: 3 } }),
  )
  const publicDocument = JSON.stringify({
    version: DASHBOARD_SCHEMA_VERSION,
    pages: [{ id: 'show', name: 'Show', panels }],
  })
  // The longest a port gets.
  await renderSite('private', '/public', serveConfiguration({ publicPort: 65535, publicDocument }))
  await waitFor(() => expect(document.querySelectorAll('section')).toHaveLength(5))
})

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

const banner = () => screen.getByText('Public dashboard.').parentElement!
const bannerBox = () => banner().getBoundingClientRect()

describe('the banner of the public dashboard on a phone', () => {
  it('has one line', () => {
    expect(bannerBox().height).toBeLessThan(20)
  })

  it.each(['read', 'edited'])('stays in view, clear of the panels, while a page is %s', async (how) => {
    if (how === 'edited') {
      await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))
      await userEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    }
    const scroller = document.querySelector('.h-dvh')!
    scroller.scrollTop = scroller.scrollHeight
    expect(scroller.scrollTop).toBeGreaterThan(300)

    const { left, top } = bannerBox()
    expect(banner()).toContainElement(document.elementFromPoint(left + 5, top + 5) as HTMLElement)

    const panel = screen.getByRole('region', { name: 'CPU utilization' })
    panel.scrollIntoView({ block: 'nearest' })
    const header = screen.getByRole('banner').getBoundingClientRect()
    expect(panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(header.bottom)
  })
})
