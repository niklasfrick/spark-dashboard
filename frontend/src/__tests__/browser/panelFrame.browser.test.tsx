import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { GridPanel } from '@/components/grid/GridPanel'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { DEFAULT_TIME_WINDOW } from '@/lib/dashboard/schema'
import { PanelHeader } from '@/components/grid/PanelHeader'
import type { PanelHeader as Header } from '@/components/grid/panelFrame'
import {
  FRAME,
  bodyBox,
  panelDensity,
  type HeaderFigures,
} from '@/components/grid/panels/mode'
import type { ElementSize } from '@/hooks/useElementSize'
import { makeReading } from '@/test/readings'
import '@/index.css'

// The panel frame, measured: the targets of its two buttons, and the room its
// header takes from the form below, which `mode.ts` counts on.

describe('the controls on a panel frame', () => {
  it('give the gear and the X 24 px targets, 8 px apart', () => {
    const { getByRole } = render(
      <MetricsStoreProvider>
        <div style={{ width: 400, height: 200 }}>
          <GridPanel
            panel={{
              id: 'power',
              type: 'gpu-power',
              geometry: { x: 0, y: 0, w: 4, h: 3 },
              binding: FOLLOW,
              window: DEFAULT_TIME_WINDOW,
            }}
            editing
            edits={{
              onRename: () => {},
              onFormChange: () => {},
              onSeriesChange: () => {},
              onWindowChange: () => {},
              onRepoint: () => {},
              onRemove: () => {},
            }}
          />
        </div>
      </MetricsStoreProvider>,
    )

    const gear = getByRole('button', { name: 'Configure GPU Power' }).getBoundingClientRect()
    const remove = getByRole('button', { name: 'Remove GPU Power' }).getBoundingClientRect()

    for (const target of [gear, remove]) {
      expect(target.width).toBeGreaterThanOrEqual(24)
      expect(target.height).toBeGreaterThanOrEqual(24)
    }
    expect(remove.left - gear.right).toBeGreaterThanOrEqual(8)
  })
})

describe('the room a panel leaves its form', () => {
  const temperature = makeReading({
    unit: 'celsius',
    now: { state: 'value', value: 99 },
    limits: { warning: 70, critical: 85 },
  })
  const each = ['Read', 'Write'].map((label) =>
    makeReading({ id: label, label, unit: 'bytes-per-sec', max: null }),
  )
  const header = (figures: HeaderFigures, over: Partial<Header> = {}): Header => ({
    source: 'GPU 0',
    figures,
    readings: figures === 'each' ? each : [temperature],
    at: 92_000,
    ...over,
  })
  const outside = (level: 'warning' | 'critical'): Partial<Header> => ({
    excursions: [{ reading: temperature, state: { level, since: 1000 } }],
  })

  function headerHeight(size: ElementSize, value: Header): number {
    const { container, unmount } = render(
      <div style={{ width: size.width, height: size.height }}>
        <PanelHeader title="GPU temperature" header={value} size={size} />
      </div>,
    )
    const box = container.querySelector('[data-panel-header]')!
    const { marginTop, marginBottom } = getComputedStyle(box)
    const height =
      box.getBoundingClientRect().height + parseFloat(marginTop) + parseFloat(marginBottom)
    unmount()
    return height
  }

  it.each([
    [150, 110],
    [300, 120],
    [300, 240],
    [420, 260],
    [620, 380],
  ])('is what the form was picked for, in every state, at %i x %i', (width, height) => {
    const size = { width, height }
    const { padY } = FRAME[panelDensity(size)]
    for (const figures of ['none', 'one', 'each'] as const) {
      // Under 200 px several values are a list, which leaves the header none.
      if (figures === 'each' && width < 200) continue
      const left = height - 2 * padY - bodyBox(size, figures).height
      for (const state of [{}, outside('warning'), outside('critical')]) {
        expect(headerHeight(size, header(figures, state)), figures).toBeCloseTo(left, 0)
      }
    }
  })

  it('does not move the title when 99 becomes 100', () => {
    const title = (value: number) => {
      const reading = { ...temperature, now: { state: 'value' as const, value } }
      const { container, unmount } = render(
        <div style={{ width: 300 }}>
          <PanelHeader
            title="A title long enough to need all the room it can get"
            header={header('one', { readings: [reading] })}
            size={{ width: 300, height: 240 }}
          />
        </div>,
      )
      const { width } = container.querySelector('h3')!.getBoundingClientRect()
      unmount()
      return width
    }
    expect(title(100)).toBe(title(99))
  })
})
