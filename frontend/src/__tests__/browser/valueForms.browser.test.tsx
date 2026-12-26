import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { FigureForm } from '@/components/grid/forms/FigureForm'
import { GaugeForm } from '@/components/grid/forms/GaugeForm'
import { LevelForm } from '@/components/grid/forms/LevelForm'
import type { ValueFormProps } from '@/components/grid/forms/figure'
import { bodyBox, drawnForm } from '@/components/grid/panels/mode'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { PANEL_DESCRIPTIONS } from '@/lib/dashboard/descriptions'
import { makeReading } from '@/test/readings'
import '@/index.css'

// The sizes in `mode.ts` promise that a form fits the box it was picked for.
// Only a real layout can hold them to it.

const FORMS = { figure: FigureForm, gauge: GaugeForm, level: LevelForm }

const one = [
  makeReading({
    unit: 'watts',
    now: { state: 'value', value: 291 },
    max: 300,
    limits: { warning: 240, critical: 285 },
  }),
]
const five = ['Combined', 'TTFT ≤ 500ms', 'ITL ≤ 50ms', 'TPOT ≤ 50ms', 'E2E ≤ 30s'].map((label) =>
  makeReading({
    id: label,
    label,
    unit: 'percent-tenths',
    now: { state: 'value', value: 88.1 },
    limits: { warning: 99, critical: 90, below: true },
    history: null,
  }),
)

const SIZES = [100, 150, 200, 260, 300, 420, 620].flatMap((width) =>
  [60, 90, 110, 150, 200, 240, 380].map((height) => ({ width, height })),
)

describe('a form of current values', () => {
  it.each([
    ['figure', one],
    ['gauge', one],
    ['level', one],
    ['figure', five],
    ['gauge', five],
    ['level', five],
  ] as const)('keeps a %s inside the box it was picked for', (chosen, readings) => {
    const type = readings.length === 1 ? 'gpu-power' : 'engine-slo-goodput'
    for (const panel of SIZES) {
      const { form, figures } = drawnForm(chosen, PANEL_DESCRIPTIONS[type], readings, panel)
      if (form !== chosen) continue
      const size = bodyBox(panel, figures)
      const Form = FORMS[form as keyof typeof FORMS]
      const props: ValueFormProps = {
        readings,
        size,
        panel,
        window: '5m',
        outside: readings.map((reading) => ({ reading, state: { level: 'critical', since: null } })),
      }
      const { container, unmount } = render(
        <MetricsStoreProvider>
          <div data-box style={size}>
            <Form {...props} />
          </div>
        </MetricsStoreProvider>,
      )
      const box = container.querySelector('[data-box]')!.getBoundingClientRect()
      for (const part of container.querySelectorAll('p, b, text, svg, dt')) {
        const { left, right, top, bottom } = part.getBoundingClientRect()
        const where = `${part.textContent} at ${panel.width} x ${panel.height}`
        expect(left, `left of ${where}`).toBeGreaterThanOrEqual(box.left - 3)
        expect(right, `right of ${where}`).toBeLessThanOrEqual(box.right + 3)
        expect(top, `top of ${where}`).toBeGreaterThanOrEqual(box.top - 3)
        expect(bottom, `bottom of ${where}`).toBeLessThanOrEqual(box.bottom + 5)
      }
      unmount()
    }
  })
})
