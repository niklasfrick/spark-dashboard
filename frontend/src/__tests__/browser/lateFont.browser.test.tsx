import '@/index.css'
import bold from '@fontsource/nunito-sans/files/nunito-sans-extra-700-normal.woff2'
import latin from '@fontsource/nunito-sans/files/nunito-sans-latin-400-normal.woff2'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cdp } from 'vitest/browser'
import { act, cleanup, render } from '@testing-library/react'
import { useEffect } from 'react'
import { GridPanel } from '@/components/grid/GridPanel'
import { LiveMotionContext } from '@/hooks/useLiveMotion'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { offeredForms } from '@/lib/dashboard/forms'
import { PANEL_DESCRIPTIONS, type DescribedPanelType } from '@/lib/dashboard/descriptions'
import { DEFAULT_TIME_WINDOW } from '@/lib/dashboard/schema'
import { snapshotAt } from '@/test/snapshot'

// A page may be drawn before a file of its face is here. Once the file comes, the
// page is as one that had it from the start. The page is being edited, so no new
// sample draws it again.

const devtools = cdp()
const release = (requestId: string) => devtools.send('Fetch.continueRequest', { requestId })
/** The requests for files of the face, or null once they may go. */
let held: string[] | null = null
let intercepted = false
devtools.on('Fetch.requestPaused', ({ requestId }) => {
  intercepted = true
  if (held) held.push(requestId)
  else void release(requestId)
})
/** Holds back the files that match. `Fetch.enable` may answer before the page's
 *  requests are intercepted, and a page drawn at once would get its files. So
 *  this asks for one of them until the request is seen. For a path that is not
 *  there, Vite would answer with the app's page and bundle the dependencies anew
 *  for it, and no spec after that would load. */
async function hold(files: string, one: string) {
  intercepted = false
  await devtools.send('Fetch.enable', { patterns: [{ urlPattern: files }] })
  while (!intercepted) await fetch(one)
  held = []
}
async function letGo() {
  const waiting = held ?? []
  held = null
  await Promise.all(waiting.map(release))
}

// Another spec may have left the files in the browser's cache.
beforeEach(async () => {
  await devtools.send('Network.setCacheDisabled', { cacheDisabled: true })
})
afterEach(async () => {
  cleanup()
  await letGo()
  await devtools.send('Fetch.disable')
  await devtools.send('Network.setCacheDisabled', { cacheDisabled: false })
})

const NOW = 1_798_326_000_000
const SHOWN = (Object.keys(PANEL_DESCRIPTIONS) as DescribedPanelType[]).flatMap((type) =>
  offeredForms(type).map((form) => ({ type, form })),
)

function Ingest() {
  const store = useMetricsStore()
  useEffect(() => {
    store.backfill(Array.from({ length: 60 }, (_, i) => snapshotAt(NOW + i * 1000, 40)))
  }, [store])
  return null
}

const page = (live: boolean) => (
  <MetricsStoreProvider>
    <Ingest />
    <LiveMotionContext.Provider value={live}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {SHOWN.map(({ type, form }) => (
          <div key={type + form} style={{ width: 300, height: 180 }}>
            <GridPanel
              panel={{
                id: type + form,
                type,
                form,
                title: 'Transfer of all devices',
                geometry: { x: 0, y: 0, w: 1, h: 1 },
                binding: FOLLOW,
                window: DEFAULT_TIME_WINDOW,
              }}
            />
          </div>
        ))}
      </div>
    </LiveMotionContext.Provider>
  </MetricsStoreProvider>
)

const settle = () =>
  act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

async function open() {
  const view = render(page(true))
  await settle()
  view.rerender(page(false))
  await settle()
  return view
}

/** Each text of a page, where it is and how wide. The minutes of a plot are left
 *  out: they go by the clock, and are years off the plot here. */
function layoutOf(container: HTMLElement): string[] {
  const found: string[] = []
  const texts = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let node; (node = texts.nextNode()); ) {
    const range = document.createRange()
    range.selectNodeContents(node)
    const { left, top, width } = range.getBoundingClientRect()
    if (left < -5000) continue
    found.push(`${node.textContent} at ${left.toFixed(1)}, ${top.toFixed(1)}, ${width.toFixed(1)} px`)
  }
  return found
}

/** Draws the page while the files that match are held back, and again when they
 *  are here. */
async function drawLate(files: string, one: string) {
  await hold(files, one)
  const late = await open()
  await vi.waitFor(() => expect(held).not.toEqual([]))
  const without = layoutOf(late.container)
  await letGo()
  await act(async () => void (await document.fonts.ready))
  await settle()
  const arrived = layoutOf(late.container)
  late.unmount()
  const fresh = layoutOf((await open()).container)
  // The files matter to this page.
  expect(without).not.toEqual(fresh)
  return { arrived, fresh }
}

// A document loads a file once, so the order of these two is theirs.
it('lays out every panel anew once the face is here', async () => {
  const { arrived, fresh } = await drawLate('*nunito-sans-latin-*.woff2*', latin)
  expect(arrived).toEqual(fresh)
})

it('lays out a bold name anew once the file with its sign is here', async () => {
  const series: { label: string } = PANEL_DESCRIPTIONS['network-io'].series[0]
  const { label } = series
  series.label = 'ΔΣ≤ΔΣ≤'
  try {
    const { arrived, fresh } = await drawLate('*nunito-sans-extra-700-*.woff2*', bold)
    expect(arrived).toEqual(fresh)
  } finally {
    series.label = label
  }
})
