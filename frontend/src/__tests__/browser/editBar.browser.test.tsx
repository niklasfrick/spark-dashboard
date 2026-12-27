import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { page as browserPage, userEvent } from 'vitest/browser'
import { render, screen } from '@testing-library/react'
import { EditModeBar, type Refusal } from '@/components/grid/EditModeBar'
import { PageConfig } from '@/components/grid/PageConfig'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import type { EngineRotation } from '@/hooks/useEngineRotation'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { resolveTheme } from '@/lib/color/resolve'
import '@/index.css'
import '@/focus.css'

// The edit bar on a phone, and keyboard focus on its controls.
//
// Both are things only a real browser can answer: jsdom measures every box as
// 0×0, and has no `:focus-visible`. The stylesheets imported above are exactly
// what the app ships.

const PHONE = { width: 390, height: 844 }
let restoreViewport = { width: 0, height: 0 }

beforeAll(async () => {
  restoreViewport = { width: window.innerWidth, height: window.innerHeight }
  await browserPage.viewport(PHONE.width, PHONE.height)
})

afterAll(async () => {
  await browserPage.viewport(restoreViewport.width, restoreViewport.height)
})

const PAGE: DashboardPage = { id: 'overview', name: 'Overview', panels: [] }

const done = async () => true

const NO_ROTATION: EngineRotation = {
  setting: null,
  choose: () => {},
  available: false,
  running: false,
  stepKey: '',
}

function Bar({
  editing = false,
  dirty = false,
  narrow = true,
  refused = null,
  removed = null,
}: {
  editing?: boolean
  dirty?: boolean
  narrow?: boolean
  refused?: Refusal | null
  removed?: string | null
}) {
  return (
    <MetricsStoreProvider>
      {/* The app's main area pads the page by 12 px at this width. */}
      <div data-testid="bar" style={{ padding: 12 }}>
        <EditModeBar
          pageName="Overview"
          editing={editing}
          dirty={dirty}
          readOnly={false}
          saving={false}
          narrow={narrow}
          refused={refused}
          removed={removed}
          tools={
            <PageConfig
              page={PAGE}
              position={0}
              pageCount={1}
              canDelete={false}
              readOnly={false}
              actions={{
                busy: false,
                rename: done,
                move: done,
                setSource: done,
                remove: done,
                resetEverything: done,
              }}
            />
          }
          rotation={NO_ROTATION}
          paletteOpen={false}
          onBegin={() => {}}
          onAdd={() => {}}
          onUndoRemove={() => {}}
          onSave={() => {}}
          onDiscard={() => {}}
        />
      </div>
    </MetricsStoreProvider>
  )
}

/** Every control and message in the bar that lies outside the viewport, by name. */
function offscreen(): string[] {
  const bar = screen.getByTestId('bar')
  return [...bar.querySelectorAll('button, a, select, p')]
    .filter((element) => {
      const box = element.getBoundingClientRect()
      return box.left < 0 || box.right > window.innerWidth
    })
    .map((element) => (element.textContent ?? '').trim())
}

describe('the edit bar on a 390 px screen', () => {
  // A phone edits like a desktop, short of moving and resizing. Reading, it
  // offers Page config and Edit layout; editing, with a removal to undo, it
  // has every control the bar has at once, the widest it can get.
  it.each<[string, Parameters<typeof Bar>[0]]>([
    ['reading', {}],
    ['editing', { editing: true }],
    ['editing, with a removal to undo', { editing: true, dirty: true, removed: 'GPU utilisation' }],
    [
      'editing, with a refused addition',
      { editing: true, dirty: true, refused: { kind: 'add', title: 'Memory', size: { w: 3, h: 3 } } },
    ],
  ])('keeps everything on screen: %s', async (_, props) => {
    render(<Bar {...props} />)

    expect(offscreen()).toEqual([])
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
  })

  it('keeps the palette on screen, though its button is mid-row', async () => {
    render(<Bar editing dirty removed="GPU utilisation" />)
    await userEvent.click(screen.getByRole('button', { name: 'Add panel' }))
    const palette = screen.getByRole('dialog', { name: 'Panel palette' }).getBoundingClientRect()

    expect(palette.left).toBeGreaterThanOrEqual(0)
    expect(palette.right).toBeLessThanOrEqual(window.innerWidth)
    expect(palette.bottom).toBeLessThanOrEqual(window.innerHeight)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
  })

  it('keeps everything on screen while Discard asks first', async () => {
    render(<Bar editing dirty removed="GPU utilisation" />)
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.getByRole('button', { name: 'Keep editing' })).toBeTruthy()

    expect(offscreen()).toEqual([])
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
  })
})

describe('keyboard focus in the edit bar', () => {
  /** The ring the operator sees, or null when nothing marks the element. */
  function ring(element: Element): string | null {
    const style = getComputedStyle(element)
    return style.outlineStyle === 'none' ? null : `${style.outlineStyle} ${style.outlineColor}`
  }

  const { ink } = resolveTheme(undefined, 'day').tokens
  const INK_RING = `solid rgb(${ink.match(/\w\w/g)!.map((pair) => parseInt(pair, 16)).join(', ')})`

  it('rings every control reached with Tab, in the one shared ink', async () => {
    render(<Bar editing dirty narrow={false} removed="GPU utilisation" />)

    const controls = ['Undo', 'Add panel', 'Discard', 'Save layout']
    for (const name of controls) {
      await userEvent.tab()
      const focused = document.activeElement as Element
      expect(focused.textContent).toBe(name)
      expect(ring(focused)).toBe(INK_RING)
    }
  })

  it('rings Page config from the keyboard', async () => {
    render(<Bar />)
    const trigger = screen.getByRole('button', { name: 'Page config' })

    await userEvent.tab()
    expect(document.activeElement).toBe(trigger)
    expect(ring(trigger)).toBe(INK_RING)
  })

  it('leaves no ring on a control clicked with the mouse', async () => {
    render(<Bar editing narrow={false} />)
    const save = screen.getByRole('button', { name: 'Save layout' })

    await userEvent.click(save)
    expect(document.activeElement).toBe(save)
    expect(ring(save)).toBeNull()
  })
})

describe('the edit bar popover triggers', () => {
  it.each<[string, Parameters<typeof Bar>[0]]>([
    ['Page config', {}],
    ['Add panel', { editing: true, narrow: false }],
  ])('%s says it opens a dialog, and whether it is open', async (name, props) => {
    render(<Bar {...props} />)
    const trigger = screen.getByRole('button', { name })

    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })
})
