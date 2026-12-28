// Records the README demo against a running `spark-dashboard --demo`.
//
// Driven by dev/record-demo.sh, which builds and starts the server, then turns
// the frames this writes into the GIF and MP4. Run on its own it needs a demo
// server already listening:
//
//   node frontend/scripts/record-demo.mjs <url> <out-dir>
//
// It writes <out-dir>/frames/*.png and <out-dir>/frames.txt, an ffmpeg concat
// list that gives every frame its real on-screen duration.
//
// Frames come from Chrome's screencast as lossless PNGs rather than from
// Playwright's recordVideo, whose low-bitrate VP8 blurs the small type and
// puts compression noise into every frame — noise a GIF has to re-encode
// frame after frame, which more than doubles its size. The capture starts on
// scene 1, so page load, the avatar wait and the history filling up are never
// in it: there is no pre-roll to trim.
//
// A chart's time axis spans the history it has, up to the panel's window
// (5 minutes by default), so capture starts at a fixed 100 s after the server
// did (SPARK_DEMO_SERVER_START, epoch seconds, set by the shell script). Every
// run then opens on well-developed waveforms of the same simulated data.
//
// Uses only the `playwright` package the browser tests already install
// (`npx playwright install chromium` once).

import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const [url = 'http://127.0.0.1:3001/', outDir = 'demo-out'] = process.argv.slice(2)
const WIDTH = 1280
const HEIGHT = 800

/** What the new page is called, typed into the dialog in scene 2. */
const PAGE_NAME = 'Qwen3 serving'
/** The panel scene 4 adds, drags and resizes, and scene 5 reconfigures. */
const ADDED_PANEL = 'GPU memory'
/** Where that panel is dragged and resized to. */
const NEIGHBOUR = 'Latency'
/** How long after the server started the capture begins. */
const WARMUP_S = 100
/** The color presets scene 3 tries on, by their names in the Colors dialog. */
const PRESETS = ['Dusk', 'Latte and Mocha']
/** Where the pointer waits while nothing is being done: between the header's
 *  controls and the panels, so that nothing under it reacts. */
const REST = { x: 700, y: 46 }

let clockStart = Date.now()
const log = (message) =>
  console.log(`  [recorder] ${((Date.now() - clockStart) / 1000).toFixed(1).padStart(5)} s  ${message}`)
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Headless video has no pointer, so the page draws one: a dot that follows
// mousemove and shrinks while the button is held, so a click reads as a click.
const CURSOR_SCRIPT = `
(() => {
  const install = () => {
    if (document.getElementById('__demo-cursor')) return
    const dot = document.createElement('div')
    dot.id = '__demo-cursor'
    Object.assign(dot.style, {
      position: 'fixed', left: '0px', top: '0px', width: '18px', height: '18px',
      margin: '-9px 0 0 -9px', borderRadius: '50%', zIndex: '2147483647',
      pointerEvents: 'none', background: 'rgba(255,255,255,0.85)',
      border: '2px solid rgba(0,0,0,0.6)', boxShadow: '0 0 6px rgba(0,0,0,0.5)',
      transition: 'transform 80ms ease-out', transform: 'translate(-100px,-100px)',
    })
    document.documentElement.appendChild(dot)
    let x = -100, y = -100, scale = 1
    const paint = () => { dot.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')' }
    window.addEventListener('mousemove', (e) => { x = e.clientX; y = e.clientY; paint() }, true)
    window.addEventListener('mousedown', () => { scale = 0.7; paint() }, true)
    window.addEventListener('mouseup', () => { scale = 1; paint() }, true)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install)
  else install()
})()
`

async function main() {
  const framesDir = path.join(outDir, 'frames')
  await rm(framesDir, { recursive: true, force: true })
  await mkdir(framesDir, { recursive: true })

  const browser = await chromium.launch()
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
    // Pinned so the chart axes read the demo clock's 12:00, wherever this runs.
    timezoneId: 'UTC',
    locale: 'en-US',
  })
  await context.addInitScript(CURSOR_SCRIPT)

  const page = await context.newPage()
  const mouse = humanMouse(page)

  log(`opening ${url}`)
  await page.goto(url, { waitUntil: 'networkidle' })
  // The pointer is already at rest, so the first frame has no cursor jump.
  await mouse.moveTo(REST.x, REST.y, 1)
  // The clock is of the last snapshot, so it is there once one has arrived.
  await page.getByRole('banner').getByText(/^\d\d:\d\d:\d\d$/).waitFor()
  await waitForAvatars(page)
  await page.evaluate(() => document.fonts.ready)
  await waitForWarmup()

  const capture = await startCapture(page, framesDir)
  clockStart = Date.now()

  // ── 1. The default page, as shipped: just live data. ───────────────────
  log('scene 1: default page')
  await pause(6000)

  // ── 2. A new, named page from the Standard starting layout. ────────────
  log('scene 2: new page from a starting layout')
  await mouse.click(page.getByRole('button', { name: 'Add page', exact: true }))
  const dialog = page.getByRole('dialog', { name: 'New page' })
  // The name field has focus already, and Standard is preselected.
  await dialog.waitFor()
  await pause(900)
  await page.keyboard.type(PAGE_NAME, { delay: 70 })
  await pause(600)
  await mouse.click(dialog.getByRole('button', { name: 'Create page' }))
  await page.getByRole('link', { name: PAGE_NAME, exact: true }).and(page.locator('[aria-current="page"]')).waitFor()
  await mouse.moveTo(REST.x, REST.y)
  await pause(2000)

  // ── 3. Try color presets on the page, then leave them: nothing is saved. ─
  log('scene 3: color presets')
  await mouse.click(page.getByRole('button', { name: 'Colors', exact: true }))
  const colors = page.getByRole('dialog', { name: 'Colors' })
  await colors.waitFor()
  await pause(700)
  for (const preset of PRESETS) {
    // The radio is transparent and covers its tile.
    await mouse.click(colors.getByRole('radio', { name: preset, exact: true }))
    await pause(1800)
  }
  await mouse.click(colors.getByRole('button', { name: 'Discard', exact: true }))
  await mouse.moveTo(REST.x, REST.y)
  await pause(800)

  // ── 4. Edit the layout: make room, add a panel, drag it, resize it. ────
  log('scene 4: edit the layout')
  await mouse.click(page.getByRole('button', { name: 'Edit layout' }))
  await pause(700)
  // The starting layout fills the page, so two engine panels go first to make
  // room for the new one. They are too narrow for a remove button of their own.
  for (const title of ['Prefill throughput', 'Decode throughput']) {
    await mouse.click(page.getByRole('button', { name: `Configure ${title}`, exact: true }))
    await pause(300)
    await mouse.click(
      page.getByRole('dialog', { name: `${title} settings` }).getByRole('button', { name: 'Remove panel' }),
    )
    await pause(300)
  }
  await pause(300)
  await mouse.click(page.getByRole('button', { name: 'Add panel' }))
  await pause(600)
  await mouse.click(
    page.getByRole('dialog', { name: 'Panel palette' }).getByRole('button', { name: ADDED_PANEL, exact: true }),
  )
  await pause(700)

  const panelItem = (name) =>
    page.locator('.grid-stack-item').filter({ has: page.getByRole('region', { name, exact: true }) })
  const item = panelItem(ADDED_PANEL)
  const neighbour = panelItem(NEIGHBOUR)

  // The new panel lands at the left edge, with a hole between it and the
  // neighbour. The grid floats panels, so the layout is saved as it is left:
  // the panel has to end flush with its neighbour, with no empty columns.
  const grid = await page.locator('.grid-stack').first().boundingBox()

  // Resize it from the bottom-right corner until its right edge meets the
  // neighbour. The handle only shows while the pointer is over the panel.
  let box = await item.boundingBox()
  await mouse.moveTo(box.x + box.width - 30, box.y + box.height - 30)
  const handle = item.locator('.ui-resizable-se')
  await handle.waitFor()
  const corner = await handle.boundingBox()
  const cx = corner.x + corner.width / 2
  const cy = corner.y + corner.height / 2
  let stop = await neighbour.boundingBox()
  await mouse.drag(cx, cy, cx + (stop.x - (box.x + box.width)), cy)
  await pause(700)

  box = await item.boundingBox()
  stop = await neighbour.boundingBox()
  if (Math.abs(box.x + box.width - stop.x) > 2 || Math.abs(box.x - grid.x) > 2) {
    throw new Error(`${ADDED_PANEL} did not end flush: x ${box.x}..${box.x + box.width}, ${NEIGHBOUR} at ${stop.x}, grid at ${grid.x}`)
  }

  // ── 5. The new panel's settings: another chart type and a longer window. ─
  log('scene 5: panel settings')
  await mouse.click(page.getByRole('button', { name: `Configure ${ADDED_PANEL}`, exact: true }))
  await pause(600)
  const settings = page.getByRole('dialog', { name: `${ADDED_PANEL} settings` })
  await mouse.click(settings.getByRole('radio', { name: 'Area', exact: true }))
  await pause(1000)
  await mouse.click(settings.getByRole('radio', { name: '15 min', exact: true }))
  await pause(1000)
  await mouse.click(settings.getByRole('button', { name: 'Done' }))
  await pause(300)
  await mouse.click(page.getByRole('button', { name: 'Save layout' }))
  await page.getByRole('button', { name: 'Edit layout' }).waitFor()
  await mouse.moveTo(REST.x, REST.y)
  await pause(1300)

  // ── 6. Back to the first page. ─────────────────────────────────────────
  log('scene 6: back to the first page')
  await mouse.click(page.getByRole('link', { name: 'Overview', exact: true }))
  await page.getByRole('link', { name: 'Overview', exact: true }).and(page.locator('[aria-current="page"]')).waitFor()
  await mouse.moveTo(REST.x, REST.y)
  await pause(2000)

  const frames = await capture.stop()
  await browser.close()
  log(`captured ${frames} frames`)
}

/**
 * Chrome's screencast, written to `dir` as numbered PNGs plus `frames.txt`.
 *
 * The screencast sends a frame only when the page repaints, so each frame's
 * duration is the time until the next one; the concat list carries those, and
 * the encoder resamples to a constant rate from there.
 */
async function startCapture(page, dir) {
  const cdp = await page.context().newCDPSession(page)
  const frames = []
  const writes = []

  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = `${String(frames.length).padStart(5, '0')}.png`
    // Falls back to the receipt time should Chrome send no timestamp.
    frames.push({ file, at: metadata?.timestamp ?? Date.now() / 1000 })
    writes.push(writeFile(path.join(dir, file), Buffer.from(data, 'base64')))
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'png', maxWidth: WIDTH, maxHeight: HEIGHT })

  return {
    async stop() {
      const end = Date.now() / 1000
      await cdp.send('Page.stopScreencast')
      await Promise.all(writes)
      if (frames.length === 0) throw new Error('the screencast sent no frames')

      const lines = ['ffconcat version 1.0']
      frames.forEach((frame, index) => {
        const next = frames[index + 1]?.at ?? end
        // The last frame is at least one output frame long, or the encoder
        // would drop it.
        const floor = index === frames.length - 1 ? 1 / 15 : 0.001
        lines.push(`file 'frames/${frame.file}'`, `duration ${Math.max(floor, next - frame.at).toFixed(3)}`)
      })
      // The concat demuxer ignores the last entry's duration unless the file
      // is listed once more.
      lines.push(`file 'frames/${frames.at(-1).file}'`)
      await writeFile(path.join(outDir, 'frames.txt'), `${lines.join('\n')}\n`)
      return frames.length
    },
  }
}

/** A Hugging Face org avatar is on the page, and every <img> has loaded. */
async function waitForAvatars(page) {
  log('waiting for model avatars')
  try {
    await page.waitForFunction(
      () => {
        const images = Array.from(document.images)
        // The engines' own icons come from this server, the avatars do not.
        return (
          images.some((image) => new URL(image.src).origin !== location.origin) &&
          images.every((image) => image.complete && image.naturalWidth > 0)
        )
      },
      undefined,
      { timeout: 30_000, polling: 250 },
    )
  } catch (error) {
    throw new Error('model avatars did not load — is huggingface.co reachable?', { cause: error })
  }
}

/** Waits until the server has been up for WARMUP_S, so the charts have history to show. */
async function waitForWarmup() {
  const startedAt = Number(process.env.SPARK_DEMO_SERVER_START)
  if (!Number.isFinite(startedAt) || startedAt <= 0) {
    log('SPARK_DEMO_SERVER_START not set; capturing after a short pause (charts may be sparse)')
    await pause(4000)
    return
  }
  const wait = startedAt * 1000 + WARMUP_S * 1000 - Date.now()
  log(`warming up: ${Math.max(0, wait / 1000).toFixed(0)} s until the capture point`)
  if (wait > 0) await pause(wait)
}

/**
 * A pointer that travels instead of teleporting: every move is a short eased
 * glide in small steps, so the drawn cursor visibly goes where it clicks.
 */
function humanMouse(page) {
  let x = WIDTH / 2
  let y = HEIGHT / 2

  async function moveTo(tx, ty, durationMs) {
    const distance = Math.hypot(tx - x, ty - y)
    const duration = durationMs ?? Math.min(700, 220 + distance * 0.7)
    const fx = x
    const fy = y
    // Paced by the clock rather than by a step count: each move costs a round
    // trip to the browser, so counted steps would run long.
    const start = Date.now()
    for (;;) {
      const t = Math.min(1, (Date.now() - start) / duration)
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
      await page.mouse.move(fx + (tx - fx) * eased, fy + (ty - fy) * eased)
      if (t >= 1) break
      await pause(12)
    }
    x = tx
    y = ty
  }

  /** To a point across the element: `across` 0 is its left edge, 1 its right.
   *  Re-reads the box after the glide and glides again if the element moved
   *  meanwhile (a menu sliding in, a grid re-flowing). */
  async function moveToLocator(locator, across = 0.5) {
    await locator.waitFor()
    for (let attempt = 0; attempt < 5; attempt++) {
      const box = await locator.boundingBox()
      await moveTo(box.x + box.width * across, box.y + box.height / 2)
      const after = await locator.boundingBox()
      if (Math.abs(after.x - box.x) < 1 && Math.abs(after.y - box.y) < 1) return
    }
  }

  /** What Playwright's click would wait for — visible, enabled, stable — but
   *  without moving the pointer: `click({ trial: true })` still moves it to the
   *  element, which would draw a stray cursor jump. */
  async function settle(locator) {
    await locator.waitFor()
    const handle = await locator.elementHandle()
    try {
      await handle.waitForElementState('enabled')
      await handle.waitForElementState('stable')
    } finally {
      await handle.dispose()
    }
  }

  return {
    moveTo,
    moveToLocator,
    async click(locator) {
      await settle(locator)
      await moveToLocator(locator)
      await pause(180)
      await page.mouse.down()
      await pause(90)
      await page.mouse.up()
    },
    /** Press at one point, glide to another, release — slowly enough for the
     *  grid to animate the placeholder along the way. */
    async drag(fromX, fromY, toX, toY) {
      await moveTo(fromX, fromY)
      await pause(250)
      await page.mouse.down()
      await pause(200)
      // A first small nudge, so the grid library recognizes a drag.
      await moveTo(fromX + 6, fromY + 3, 120)
      await moveTo(toX, toY, 1100)
      await pause(300)
      await page.mouse.up()
    },
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
