/**
 * The stacked column as an operator rearranges it: a panel dragged by its
 * header, or moved one place with a button.
 *
 * The column is drawn in the order its elements are in, so what is seen, tabbed
 * through and read out is the same. That order is the page's, and `GridPage` puts
 * it on the elements. Here a panel only looks as if it were elsewhere: a drag
 * moves elements with transforms until the panel is let go, and once the page has
 * changed the order, each travels to its new place from where it was seen.
 */

import { landingPlace, type ColumnBox } from '@/lib/dashboard/phoneOrder'

/** As the engine's own touch drag on a wider screen: a finger that rests this
 *  long picks the panel up, and one that travels further first is scrolling. */
const HOLD_MS = 300
const HOLD_SLOP_PX = 10
/** A small panel's header is lower than a finger. */
const GRIP_MIN_PX = 44
/** How close to an edge of the view the finger has the page scroll, and how
 *  fast at the edge itself. */
const EDGE_PX = 80
const EDGE_PX_PER_S = 900
/** DESIGN.md, "Motion": a panel that moves in edit mode. */
const MOVE_MS = 200

/** The upper edge of the view is this far below the edit bar. */
const BAR_GAP_PX = 8
/** Taps no further apart than this are one run, meant for one panel. */
const TAP_RUN_MS = 500

const GLIDE = 'column-glide'

const itemsOf = (column: Element) => [
  ...column.querySelectorAll<HTMLElement>(':scope > .grid-stack-item'),
]
const idOf = (item: Element) => item.getAttribute('gs-id') ?? ''

/**
 * Safari has no `moveBefore()`, and an element it takes out and puts back has
 * lost its scroll: a log would be at its oldest lines. The engine asks the column
 * for the method too when it sorts, so this one is there for both.
 */
function keepScrollOnMove(column: Element): void {
  // jsdom and Safari: the types only know browsers that have it.
  if (typeof column.moveBefore === 'function') return
  column.moveBefore = (item: Element, before: Node | null) => {
    const scrolled = [...item.querySelectorAll('*')]
      .map((element) => ({ element, top: element.scrollTop, left: element.scrollLeft }))
      .filter(({ top, left }) => top !== 0 || left !== 0)
    column.insertBefore(item, before)
    for (const { element, top, left } of scrolled) {
      element.scrollTop = top
      element.scrollLeft = left
    }
  }
}

/**
 * Puts the column's elements in the order of `ids`. One stays where it is and the
 * others go round it, because in Safari an element loses the focus when it is
 * moved: the one an arrow was pressed on, or else the one that has the focus.
 */
export function arrangeColumn(column: Element, ids: readonly string[]): void {
  const drawn = itemsOf(column)
  const items = ids.flatMap((id) => drawn.find((item) => idOf(item) === id) ?? [])
  // A tap on a button does not focus it in Safari, so the panel says so itself.
  const pressed = items.findIndex((item) => item.dataset.pressed !== undefined)
  const focused = items.findIndex((item) => item.contains(document.activeElement))
  const still = Math.max(0, pressed < 0 ? focused : pressed)
  keepScrollOnMove(column)
  for (let i = still - 1; i >= 0; i--) {
    if (items[i].nextElementSibling !== items[i + 1]) column.moveBefore(items[i], items[i + 1])
  }
  for (let i = still + 1; i < items.length; i++) {
    if (items[i].previousElementSibling !== items[i - 1]) {
      column.moveBefore(items[i], items[i - 1].nextSibling)
    }
  }
}

/**
 * Has a panel that `move` puts elsewhere in the column go there. The page scrolls
 * with it, so the button that was pressed stays under the finger for the next press
 * and it is the other panels that are seen to pass. Near the top and the end of
 * the page it cannot scroll that far, and the button leaves the finger: see
 * `endTapRun`.
 */
export function stepInColumn(column: Element, panelId: string, move: () => void): void {
  const items = itemsOf(column)
  const item = items.find((candidate) => idOf(candidate) === panelId)
  if (!item) return move()
  glide(items, item, () => {
    const scroller = scrollerOf(column)
    const before = item.offsetTop - scroller.scrollTop
    item.dataset.pressed = ''
    move()
    delete item.dataset.pressed
    scroller.scrollTop = item.offsetTop - before
    if (Math.abs(item.offsetTop - scroller.scrollTop - before) >= 1) endTapRun(column, item)
  })
}

/**
 * Has the rest of a run of taps on an arrow of `item` do nothing once that arrow
 * has left the finger. The next tap would move the panel that is there now, often
 * right back, or be the second half of a double click that opens its settings.
 * The run is over once the finger rests, and a key is never part of it.
 */
function endTapRun(column: Element, item: Element): void {
  const over = new AbortController()
  const waitForRest = () => window.setTimeout(() => over.abort(), TAP_RUN_MS)
  let timer = waitForRest()
  const tapped = (event: Event) => {
    const { type, detail, target } = event as MouseEvent
    if (detail === 0) return
    window.clearTimeout(timer)
    timer = waitForRest()
    if (type === 'dblclick' || !item.contains(target as Element)) event.stopPropagation()
  }
  column.addEventListener('click', tapped, { capture: true, signal: over.signal })
  column.addEventListener('dblclick', tapped, { capture: true, signal: over.signal })
}

/** A pointer that is down on a header and has not become a drag. */
interface Press {
  item: HTMLElement
  pointerId: number
  x: number
  y: number
  timer?: number
}

interface Drag {
  pointerId: number
  items: HTMLElement[]
  boxes: ColumnBox[]
  from: number
  to: number
  scroller: Element
  /** Between which two heights the page is in view: under the edit bar, however
   *  many lines that has, and above the end of the screen. */
  view: { top: number; bottom: number }
  /** Where the pointer and the column were when the panel was picked up. The
   *  column moves when the page scrolls, and when an alarm comes in above it. */
  startY: number
  startTop: number
  y: number
  frame: number
  /** When the last frame was, and what it left of a pixel to scroll. */
  at: number
  owed: number
}

/**
 * Lets the panels of the column be dragged by their headers, until the function
 * it returns is called. `onMove` hears the panel and its new place once it has
 * been let go in another one, and has put it there when it returns.
 *
 * A finger has to rest first, so that a swipe that starts on a header scrolls
 * the page. A mouse picks the panel up as soon as it travels, as on the desktop
 * grid. A second finger, Escape, and whatever takes the pointer away put the
 * panel back.
 */
export function dragInColumn(
  column: HTMLElement,
  onMove: (panelId: string, to: number) => void,
): () => void {
  let press: Press | null = null
  let drag: Drag | null = null

  const begin = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0) return
    const target = event.target as Element
    const item = target.closest<HTMLElement>('.grid-stack-item')
    if (!item || target.closest('button') || !onHeader(item, event.clientY)) return
    press = { item, pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    if (event.pointerType !== 'mouse') press.timer = window.setTimeout(pickUp, HOLD_MS)
    listen('addEventListener')
  }

  const pickUp = () => {
    if (!press) return
    const { item, pointerId, y, timer } = press
    const items = itemsOf(column)
    const from = items.indexOf(item)
    // Removed while the finger rested on it.
    if (from < 0) return cancel()
    window.clearTimeout(timer)
    press = null
    const scroller = scrollerOf(column)
    const box = scroller.getBoundingClientRect()
    const bar = scroller.querySelector('header')?.getBoundingClientRect().bottom ?? box.top
    drag = {
      pointerId,
      items,
      boxes: items.map(({ offsetTop, offsetHeight }) => ({ top: offsetTop, height: offsetHeight })),
      from,
      to: from,
      scroller,
      view: {
        top: Math.max(box.top, bar + BAR_GAP_PX),
        bottom: Math.min(box.bottom, window.innerHeight),
      },
      startY: y,
      startTop: column.getBoundingClientRect().top,
      y,
      frame: requestAnimationFrame(follow),
      at: performance.now(),
      owed: 0,
    }
    column.dataset.dragging = ''
    item.dataset.held = ''
  }

  /** Every frame, because the page may scroll under a finger that rests. */
  const follow = (now: number) => {
    if (!drag) return
    drag.owed += (edgeSpeed(drag) * Math.max(now - drag.at, 0)) / 1000
    drag.at = now
    // Not every browser scrolls by less than a pixel.
    const step = Math.trunc(drag.owed)
    drag.owed -= step
    if (step !== 0) drag.scroller.scrollTop += step
    place(column, drag)
    drag.frame = requestAnimationFrame(follow)
  }

  const move = (event: PointerEvent) => {
    if (press?.pointerId === event.pointerId) {
      const travelled = Math.abs(event.clientX - press.x) + Math.abs(event.clientY - press.y)
      if (travelled <= HOLD_SLOP_PX) return
      if (event.pointerType === 'mouse') pickUp()
      else cancel()
    }
    if (drag?.pointerId === event.pointerId) drag.y = event.clientY
  }

  const release = (event: PointerEvent) => {
    if (drag?.pointerId === event.pointerId) {
      drag.y = event.clientY
      place(column, drag)
      letGo(drag.to)
    } else if (press?.pointerId === event.pointerId) {
      cancel()
    }
  }

  const cancel = () => {
    if (drag) return letGo(drag.from)
    window.clearTimeout(press?.timer)
    press = null
    listen('removeEventListener')
  }

  const letGo = (to: number) => {
    if (!drag) return
    const { items, from, frame } = drag
    cancelAnimationFrame(frame)
    drag = null
    listen('removeEventListener')
    glide(items, items[from], () => {
      delete column.dataset.dragging
      delete items[from].dataset.held
      for (const item of items) item.style.transform = ''
      if (to !== from) onMove(idOf(items[from]), to)
    })
  }

  const secondFinger = (event: PointerEvent) => {
    if (event.pointerId !== (press ?? drag)?.pointerId) cancel()
  }
  const taken = (event: PointerEvent) => {
    if (event.pointerId === (press ?? drag)?.pointerId) cancel()
  }
  const escape = (event: KeyboardEvent) => {
    if (event.key === 'Escape') cancel()
  }
  const listen = (change: 'addEventListener' | 'removeEventListener') => {
    document[change]('pointerdown', secondFinger as EventListener, true)
    document[change]('pointermove', move as EventListener)
    document[change]('pointerup', release as EventListener)
    document[change]('pointercancel', taken as EventListener)
    document[change]('keydown', escape as EventListener)
  }

  // The browser asks a touch move whether it may scroll, and only a listener
  // that was there before the finger came down can say no.
  const holdPage = (event: TouchEvent) => {
    if (drag && event.cancelable) event.preventDefault()
  }
  // What a long press brings up otherwise: a menu, or a copy of the logo.
  const holdMenu = (event: Event) => {
    if (press || drag) event.preventDefault()
  }
  column.addEventListener('pointerdown', begin)
  column.addEventListener('touchmove', holdPage, { passive: false })
  column.addEventListener('contextmenu', holdMenu)
  column.addEventListener('dragstart', holdMenu)

  return () => {
    cancel()
    column.removeEventListener('pointerdown', begin)
    column.removeEventListener('touchmove', holdPage)
    column.removeEventListener('contextmenu', holdMenu)
    column.removeEventListener('dragstart', holdMenu)
  }
}

function onHeader(item: Element, y: number): boolean {
  const header = item.querySelector('[data-panel-header]')?.getBoundingClientRect().height ?? 0
  return y - item.getBoundingClientRect().top <= Math.max(GRIP_MIN_PX, header)
}

/** Draws a drag: the panel at the finger, and the ones it has passed moved over
 *  by the room it takes. It does not leave the column. */
function place(column: Element, drag: Drag): void {
  const { items, boxes, from } = drag
  const own = boxes[from]
  const end = boxes[boxes.length - 1]
  const passed = drag.startTop - column.getBoundingClientRect().top
  const offset = Math.min(
    Math.max(drag.y - drag.startY + passed, boxes[0].top - own.top),
    end.top + end.height - own.top - own.height,
  )
  drag.to = landingPlace(boxes, from, offset)
  const gap = boxes.length > 1 ? boxes[1].top - boxes[0].top - boxes[0].height : 0
  const room = own.height + gap
  items.forEach((item, i) => {
    const by =
      i === from ? offset : i > from && i <= drag.to ? -room : i < from && i >= drag.to ? room : 0
    item.style.transform = by === 0 ? '' : `translateY(${by}px)`
  })
}

/**
 * How fast the page scrolls under a drag, in px per second, up being negative:
 * faster the nearer the finger is to an edge of what the header leaves in view.
 * It counts no more than the finger has travelled that way, or a panel picked up
 * right under the header would run off on its own.
 */
function edgeSpeed({ view, startY, y }: Drag): number {
  const up = Math.min(view.top + EDGE_PX - y, startY - y, EDGE_PX)
  const down = Math.min(y - view.bottom + EDGE_PX, y - startY, EDGE_PX)
  const depth = up > 0 ? -up : down > 0 ? down : 0
  return (depth / EDGE_PX) * EDGE_PX_PER_S
}

/** What scrolls the column: on a phone the app under its header. */
function scrollerOf(column: Element): Element {
  for (let box = column.parentElement; box; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box
  }
  return document.scrollingElement ?? document.documentElement
}

/** Makes a change to the column, and has every panel travel from where it was
 *  seen to where the change put it, `held` above the others. */
function glide(items: readonly HTMLElement[], held: HTMLElement, change: () => void): void {
  const top = (item: Element) => item.getBoundingClientRect().top
  const was = items.map(top)
  for (const item of items) {
    for (const running of item.getAnimations()) if (running.id === GLIDE) running.cancel()
  }
  change()
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const by = items.map((item, i) => was[i] - top(item))
  items.forEach((item, i) => {
    if (Math.abs(by[i]) < 1) return
    const zIndex = item === held ? 1 : 0
    item.animate(
      [
        { transform: `translateY(${by[i]}px)`, zIndex },
        { transform: 'none', zIndex },
      ],
      { id: GLIDE, duration: MOVE_MS, easing: 'ease-out' },
    )
  })
}
