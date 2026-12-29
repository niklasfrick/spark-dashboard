import { beforeAll, describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { GridPanel } from '@/components/grid/GridPanel'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { PANEL_TYPE_IDS, defaultPanelTitle } from '@/lib/dashboard/panels'
import { panelDescription } from '@/lib/dashboard/descriptions'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { DEFAULT_TIME_WINDOW } from '@/lib/dashboard/schema'
import { PanelHeader } from '@/components/grid/PanelHeader'
import type { PanelHeader as Header } from '@/components/grid/panelFrame'
import {
  FRAME,
  PLATE_PX,
  bodyBox,
  controlsWidth,
  headerFigure,
  panelDensity,
  type HeaderFigures,
} from '@/components/grid/panels/mode'
import type { ElementSize } from '@/hooks/useElementSize'
import { makeReading } from '@/test/readings'
import '@/index.css'

// The fallback face has other widths and line heights.
beforeAll(async () => {
  await Promise.all(['14px "Nunito Sans"', '700 14px "Nunito Sans"'].map((font) => document.fonts.load(font)))
})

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
              onColorChange: () => {},
              onColorSpread: () => {},
              onColorReset: () => {},
              onTotalsChange: () => {},
              onWindowChange: () => {},
              onRepoint: () => {},
              onRemove: () => {},
            }}
          />
        </div>
      </MetricsStoreProvider>,
    )

    const gear = getByRole('button', { name: 'Configure GPU power' }).getBoundingClientRect()
    const remove = getByRole('button', { name: 'Remove GPU power' }).getBoundingClientRect()

    for (const target of [gear, remove]) {
      expect(target.width).toBeGreaterThanOrEqual(24)
      expect(target.height).toBeGreaterThanOrEqual(24)
    }
    expect(remove.left - gear.right).toBeGreaterThanOrEqual(8)
  })
})

describe('a default title', () => {
  // Panels of 2 x 1, 2 x 2, 3 x 1 and 4 x 3 on a 1280 x 800 laptop.
  const SIZES = [
    [205, 86],
    [205, 178],
    [310, 86],
    [415, 270],
  ]
  const value = (unit: SeriesReading['unit'], now: number, max: number | null, limited: boolean) =>
    makeReading({
      unit,
      max,
      now: { state: 'value', value: now },
      limits: limited ? { warning: 70, critical: 100 } : null,
    })

  it.each(SIZES)('is whole at %i x %i, with the value and with the buttons', (width, height) => {
    const size = { width, height }
    for (const type of PANEL_TYPE_IDS) {
      const title = defaultPanelTitle(type)
      const limited = panelDescription(type)?.series.some((series) => 'limits' in series) ?? false
      for (const reading of [
        value('percent', 97, 100, limited),
        value('tokens-per-sec', 12_345, null, limited),
      ]) {
        for (const editing of [false, true]) {
          const { container, unmount } = render(
            <div style={{ width, padding: `0 ${FRAME[panelDensity(size)].padX}px`, boxSizing: 'border-box' }}>
              <PanelHeader
                title={title}
                header={{
                  source: 'GPU 0',
                  figures: 'one',
                  readings: [reading],
                  excursions: reading.limits
                    ? [{ reading, state: { level: 'warning', since: 1000 } }]
                    : [],
                  at: 92_000,
                }}
                size={size}
                controls={editing && <span style={{ flex: 'none', width: controlsWidth(size) }} />}
              />
            </div>,
          )
          const heading = container.querySelector('h3')!
          const row = heading.parentElement!.parentElement!
          const what = `${title}, ${reading.unit}${editing ? ', edited' : ''}`
          expect(heading.scrollWidth, what).toBeLessThanOrEqual(heading.clientWidth)
          // The plate of a state reaches into the padding, not the value.
          expect(row.scrollWidth, what).toBeLessThanOrEqual(row.clientWidth + PLATE_PX / 2)
          unmount()
        }
      }
    }
  })
})

describe('the one value of a header', () => {
  // Under its title, and beside it.
  it.each([
    [150, 86],
    [310, 178],
  ])('ends at the right edge of %i x %i, and stays there on a plate', (width, height) => {
    const size = { width, height }
    const reading = makeReading({
      unit: 'percent',
      max: 100,
      now: { state: 'value', value: 97 },
      limits: { warning: 80, critical: 95 },
    })
    const right = (excursions: Header['excursions']) => {
      const { container, unmount } = render(
        <div style={{ width, padding: `0 ${FRAME[panelDensity(size)].padX}px` }}>
          <PanelHeader
            title="CPU"
            header={{ source: 'GPU 0', figures: 'one', readings: [reading], excursions }}
            size={size}
          />
        </div>,
      )
      const unit = container.querySelector('b')!.nextElementSibling!
      const gap = container.firstElementChild!.getBoundingClientRect().right - unit.getBoundingClientRect().right
      unmount()
      return Math.round(gap)
    }
    const { padX } = FRAME[panelDensity(size)]
    expect(right([])).toBe(padX)
    expect(right([{ reading, state: { level: 'warning', since: null } }])).toBe(padX)
  })
})

describe('a source beside several values', () => {
  // The width of 6 columns at 1280.
  const size = { width: 630, height: 272 }
  const source = 'All models, 2 of 2 serving, 1 of 2 reporting'

  it.each(['value', 'pending'] as const)('is whole while the first is a %s', (state) => {
    const rate = (label: string, now: SeriesReading['now']) =>
      makeReading({ id: label, label, unit: 'tokens-per-sec', max: null, awaited: true, now })
    const usual = { state: 'value', value: 155.3 } as const
    const live = state === 'value' ? usual : { state, served: true }
    const { getByText } = render(
      <div style={{ width: size.width, padding: `0 ${FRAME[panelDensity(size)].padX}px` }}>
        <PanelHeader
          title="Decode throughput"
          header={{
            source,
            figures: 'each',
            readings: [rate('Live', live), rate('Avg', usual), rate('Per request', usual)],
          }}
          size={size}
        />
      </div>,
    )
    const line = getByText(source).parentElement!.parentElement!
    expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth)
  })
})

describe('the room a panel leaves its form', () => {
  const TITLE = 'GPU temperature'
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
    readings: figures === 'each' || figures === 'rows' ? each : [temperature],
    at: 92_000,
    ...over,
  })
  const outside = (level: 'warning' | 'critical'): Partial<Header> => ({
    excursions: [{ reading: temperature, state: { level, since: 1000 } }],
  })

  function headerHeight(size: ElementSize, value: Header, controls?: ReactNode): number {
    const { container, unmount } = render(
      <div style={{ width: size.width, height: size.height }}>
        <PanelHeader title={TITLE} header={value} size={size} controls={controls} />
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
    [230, 120],
    [300, 120],
    [300, 240],
    [420, 260],
    [620, 380],
  ])('is what the form was picked for, in every state and in edit mode, at %i x %i', (width, height) => {
    const size = { width, height }
    const { padY } = FRAME[panelDensity(size)]
    for (const figures of ['none', 'one', 'each', 'rows'] as const) {
      // Under 200 px several values are a list, which leaves the header none.
      if (figures === 'each' && width < 200) continue
      // A small panel has no height for rows.
      if (figures === 'rows' && panelDensity(size) === 'small') continue
      const figure = figures === 'one' ? headerFigure(TITLE, temperature, size) : null
      const left = height - 2 * padY - bodyBox(size, figures, figure, each.length).height
      for (const state of [{}, outside('warning'), outside('critical')]) {
        expect(headerHeight(size, header(figures, state)), figures).toBeCloseTo(left, 0)
        const edited = headerHeight(size, header(figures, state), <button>Configure</button>)
        expect(edited, `${figures}, edited`).toBeCloseTo(left, 0)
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
