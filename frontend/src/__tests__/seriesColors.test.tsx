import { render, screen } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { DescribedPanel } from '@/components/grid/panels/DescribedPanel'
import { PanelFrameContext } from '@/components/grid/panelFrame'
import { ColorsContext } from '@/hooks/useColors'
import { ConnectionLostContext } from '@/hooks/useConnectionLost'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import { heatStyle, paint, resolveTheme } from '@/lib/color/resolve'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { presetSlot, type DashboardColors } from '@/lib/dashboard/colors'
import type { PanelForm } from '@/lib/dashboard/forms'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { snapshotAt } from '@/test/snapshot'

const GIB = 1024 ** 3
const T0 = 1_700_000_000_000

function Ingest() {
  const store = useMetricsStore()
  useEffect(() => {
    for (let i = 0; i < 60; i++) {
      const snapshot = snapshotAt(T0 + i * 1000)
      store.ingest({
        ...snapshot,
        cpu: {
          ...snapshot.cpu,
          per_core: Array.from({ length: 20 }, (_, id) => ({ id, usage_percent: id * 5 })),
        },
        memory: {
          ...snapshot.memory,
          total_bytes: 128 * GIB,
          used_bytes: 70 * GIB,
          available_bytes: 58 * GIB,
          cached_bytes: 20 * GIB,
          gpu_estimated_bytes: 30 * GIB,
        },
      })
    }
  }, [store])
  return null
}

const FRAME = { size: { width: 620, height: 400 }, report: () => {} }

function show(panels: Partial<DashboardPanel>[], colors?: DashboardColors, wrap = (page: ReactNode) => page) {
  const theme = resolveTheme(colors, 'day')
  const view = render(
    <ColorsContext.Provider value={{ colors, stored: colors, theme, preview: () => {} }}>
      <MetricsStoreProvider>
        <Ingest />
        <PanelFrameContext.Provider value={FRAME}>
          {wrap(
            panels.map((panel, i) => (
              <section key={i} aria-label={`${i}`}>
                <DescribedPanel
                  panel={{
                    id: `${i}`,
                    type: 'memory',
                    geometry: { x: 0, y: 0, w: 6, h: 3 },
                    window: '5m',
                    binding: FOLLOW,
                    ...panel,
                  }}
                />
              </section>
            )),
          )}
        </PanelFrameContext.Provider>
      </MetricsStoreProvider>
    </ColorsContext.Provider>,
  )
  return { theme, ...view }
}

/** What the marks of the series called `name` are drawn in. */
function colorsOf(panel: HTMLElement, name: string): string[] {
  const own = (element: Element | null | undefined) =>
    element?.closest<HTMLElement>('[style*="--c:"]')?.style.getPropertyValue('--c')
  // Beside its name, in a table and in tiles.
  const keys = [...panel.querySelectorAll('th, dt')]
    .filter(({ textContent }) => textContent?.startsWith(name))
    .map((head) => head.querySelector('rect')?.getAttribute('fill'))
  // On its part, at its line's end, or in a scale of its own.
  const named = [...panel.querySelectorAll('text')].filter(({ textContent }) => textContent === name)
  const scales = [...panel.querySelectorAll(`svg[aria-label^="${name} "]`)]
  // The one series of a plot.
  const marks = [...panel.querySelectorAll('[data-marks] [class*="(--c)"]')]
  const found = [...keys, ...[...named, ...scales].map(own)].filter(Boolean)
  return [...new Set(found.length > 0 ? found : marks.map(own))] as string[]
}

const panelAt = (i: number) => screen.getByRole('region', { name: `${i}` })

describe('the color of a series', () => {
  it.each<[form: PanelForm, series: string[], name?: string]>([
    ['line', ['cpu']],
    ['area', ['cpu']],
    ['columns', ['cpu']],
    ['line', ['gpu', 'cpu']],
    ['area', ['gpu', 'cpu', 'cache']],
    ['stacked', ['gpu', 'cpu', 'cache']],
    ['stacked', ['used', 'cpu', 'cache']],
    ['line', ['used'], 'Used'],
    ['level', ['used'], 'Used'],
    ['gauge', ['used', 'cpu'], 'Used'],
    ['figure', ['cpu', 'cache']],
    ['table', ['gpu', 'cpu', 'cache', 'free']],
  ])('is the same in a %s of %j', (form, series, name = 'CPU') => {
    const { theme } = show([{ form, series }])
    expect(colorsOf(panelAt(0), name)).toEqual([paint(theme, presetSlot('memory', name.toLowerCase())).color])
  })

  it('is not that of the line on top of a stack, where the line is a sum', () => {
    const { theme } = show([
      { form: 'stacked' },
      { form: 'stacked', type: 'network-io' },
      { form: 'line', series: ['used'] },
    ])
    const line = (i: number) =>
      [...panelAt(i).querySelectorAll('[data-marks] path')]
        .find((path) => path.getAttribute('fill') === 'none')!
        .closest<HTMLElement>('[style*="--c:"]')!
        .style.getPropertyValue('--c')
    expect(line(0)).toBe(theme.tokens.ink)
    expect(line(1)).toBe(paint(theme, presetSlot('network-io', 'rx')).color)
    expect(line(2)).toBe(paint(theme, presetSlot('memory', 'used')).color)
  })

  it.each(['heatmap', 'cells'] as const)('gives a %s its five steps', (form) => {
    const colors: DashboardColors = { preset: 'linen', series: { 'cpu-cores.*': '#8A2BE2' } }
    const { theme, container } = show([{ type: 'cpu-cores', form }], colors)
    const steps = heatStyle(theme, paint(theme, '#8A2BE2').color)
    const drawn = container.querySelector<HTMLElement>('[style*="--heat-1"]')!
    for (const [name, step] of Object.entries(steps)) {
      expect(drawn.style.getPropertyValue(name), name).toBe(step)
    }
  })

  it('is what the operator chose wherever it is shown, and in one panel what they chose there', () => {
    const colors: DashboardColors = { preset: 'linen', series: { 'memory.cpu': '#8A2BE2' } }
    const { theme } = show(
      [
        { form: 'line', series: ['cpu'] },
        { form: 'stacked', series: ['cpu', 'cache'], colors: { cpu: '#0A8F6C' } },
        { form: 'table' },
      ],
      colors,
    )
    const everywhere = paint(theme, '#8A2BE2').color
    expect(colorsOf(panelAt(0), 'CPU')).toEqual([everywhere])
    expect(colorsOf(panelAt(1), 'CPU')).toEqual([paint(theme, '#0A8F6C').color])
    expect(colorsOf(panelAt(1), 'Cache')).toEqual([paint(theme, presetSlot('memory', 'cache')).color])
    expect(colorsOf(panelAt(2), 'CPU')).toEqual([everywhere])
  })

  it('goes with the connection', () => {
    const { theme } = show(
      [
        { form: 'line', series: ['cpu'] },
        { form: 'table', series: ['cpu', 'cache'] },
      ],
      undefined,
      (page) => <ConnectionLostContext.Provider value={true}>{page}</ConnectionLostContext.Provider>,
    )
    expect(colorsOf(panelAt(0), 'CPU')).toEqual([theme.tokens['ink-2']])
    expect(colorsOf(panelAt(1), 'CPU')).toEqual([theme.tokens['ink-2']])
  })
})
