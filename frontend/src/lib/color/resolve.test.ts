import { describe, expect, it } from 'vitest'
import type { ColorChoice, DashboardColors } from '@/lib/dashboard/colors'
import { contrast, toLch, type Hex } from './oklch'
import { DEFAULT_PRESET, PRESET_IDS, PRESETS, SLOTS } from './presets'
import { heatRamp, heatStyle, paint, paintStyle, resolveTheme, seriesColor } from './resolve'

const THEMES = ['day', 'night'] as const

/** Colors from the whole cube, the same on every run. */
function colors(count: number): Hex[] {
  let state = 7
  const next = () => (state = (state * 48271) % 2147483647)
  return Array.from(
    { length: count },
    () => `#${(next() % 0x1000000).toString(16).padStart(6, '0').toUpperCase()}` as Hex,
  )
}
const ANY: Hex[] = ['#000000', '#FFFFFF', '#808080', '#FF0000', '#FFFF00', '#0000FF', ...colors(60)]

describe('a color in a plot', () => {
  it.each(PRESET_IDS)('has 3:1 on every ground of %s, whatever was chosen', (preset) => {
    for (const name of THEMES) {
      const theme = resolveTheme({ preset }, name)
      for (const chosen of ANY) {
        const { color, plot, band } = paint(theme, chosen)
        const { tokens } = theme
        for (const ground of [plot, band, tokens.plot, tokens.band, tokens.panel]) {
          expect(contrast(color, ground), `${chosen} by ${name}`).toBeGreaterThanOrEqual(3)
        }
      }
    }
  })

  it.each(PRESET_IDS)('has it on the tint of any other color of %s too', (preset) => {
    for (const name of THEMES) {
      const theme = resolveTheme({ preset }, name)
      const paints = [...SLOTS, ...ANY].map((choice) => paint(theme, choice))
      const least = Math.min(
        ...paints.flatMap(({ color }) =>
          paints.flatMap(({ plot, band }) => [contrast(color, plot), contrast(color, band)]),
        ),
      )
      expect(least, name).toBeGreaterThan(2.99)
    }
  })

  it('has 3:1 on the grounds of any ground color too', () => {
    for (const name of THEMES) {
      for (const ground of ANY) {
        const theme = resolveTheme({ preset: DEFAULT_PRESET, ground }, name)
        for (const slot of SLOTS) {
          const least = name === 'day' ? theme.tokens.plot : theme.tokens.band
          expect(contrast(paint(theme, slot).color, least)).toBeGreaterThanOrEqual(3)
        }
      }
    }
  })
})

describe('the panel a series is in', () => {
  const type = 'engine-latency'
  const shades = (colors: DashboardColors | undefined, panel?: Record<string, ColorChoice>) => {
    const theme = resolveTheme(colors, 'day')
    return seriesColor(theme, colors, { type, colors: panel }, 'queue').color
  }
  const everywhere: DashboardColors = {
    preset: DEFAULT_PRESET,
    series: { 'engine-latency.queue': '#1C1C8C' },
  }

  it('is asked for its own color first, then the document, then the preset', () => {
    const preset = shades(undefined)
    expect(shades(everywhere)).toBe('#1C1C8C')
    expect(shades(everywhere, { queue: '#8C1C1C' })).toBe('#8C1C1C')
    expect(shades(everywhere, { ttft: '#8C1C1C' })).toBe('#1C1C8C')
    expect([shades(everywhere), '#8C1C1C']).not.toContain(preset)
  })

  it('can take another of the eight, which follows the preset', () => {
    for (const preset of PRESET_IDS) {
      const theme = resolveTheme({ preset }, 'night')
      expect(seriesColor(theme, { preset }, { type, colors: { queue: 4 } }, 'queue')).toEqual(
        paint(theme, 4),
      )
    }
  })

  it('can be the cores, which share one color', () => {
    const theme = resolveTheme(undefined, 'day')
    const own = { type: 'cpu-cores', colors: { '*': '#1C1C8C' as const } }
    expect(seriesColor(theme, undefined, own, 'core:3').color).toBe('#1C1C8C')
    expect(seriesColor(theme, undefined, own, 'core:19').color).toBe('#1C1C8C')
  })

  it('takes one of the eight in the color the operator gave it', () => {
    const colors: DashboardColors = { preset: DEFAULT_PRESET, slots: { 2: '#1C1C8C' } }
    expect(paint(resolveTheme(colors, 'day'), 2).color).toBe('#1C1C8C')
    expect(paint(resolveTheme(colors, 'day'), 1)).toEqual(paint(resolveTheme(undefined, 'day'), 1))
  })
})

describe('a part of a stack', () => {
  it('is lighter than its line by day and the same by night, with a name that reads', () => {
    for (const preset of PRESET_IDS) {
      const [day, night] = THEMES.map((name) => resolveTheme({ preset }, name))
      for (const choice of [...SLOTS, ...ANY]) {
        const byDay = paint(day, choice)
        expect(toLch(byDay.part).lightness).toBeGreaterThan(toLch(byDay.color).lightness)
        const byNight = paint(night, choice)
        expect(byNight.part).toBe(byNight.color)
        for (const { part, onPart } of [byDay, byNight]) {
          expect(contrast(onPart, part), `${choice} of ${preset}`).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })
})

describe('a theme', () => {
  it('takes the hue of a ground color, and keeps every text readable on it', () => {
    for (const name of THEMES) {
      for (const ground of ANY) {
        const { tokens } = resolveTheme({ preset: DEFAULT_PRESET, ground }, name)
        for (const token of ['page', 'panel', 'plot', 'band'] as const) {
          const what = `${ground} ${token} by ${name}`
          expect(contrast(tokens.ink, tokens[token]), what).toBeGreaterThanOrEqual(7)
          expect(contrast(tokens['ink-2'], tokens[token]), what).toBeGreaterThanOrEqual(4.5)
        }
        expect(contrast(tokens['on-select'], tokens.select)).toBeGreaterThanOrEqual(4.5)
      }
      const blue = resolveTheme({ preset: DEFAULT_PRESET, ground: '#0000FF' }, name).tokens
      expect(Math.abs(toLch(blue.panel).hue - toLch('#0000FF').hue)).toBeLessThan(6)
    }
  })

  it('makes any accent one that words can stand on', () => {
    for (const name of THEMES) {
      for (const accent of ANY) {
        const { tokens } = resolveTheme({ preset: DEFAULT_PRESET, accent }, name)
        expect(contrast(tokens['on-select'], tokens.select)).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(resolveTheme({ preset: DEFAULT_PRESET, accent: '#4B0082' }, 'day')).toMatchObject({
      tokens: { select: '#4B0082' },
      accentAdjusted: false,
    })
  })

  it('never changes the alarm colors', () => {
    const alarms = ({ warn, crit }: { warn: Hex; crit: Hex }) => ({ warn, crit })
    const own = { ground: '#0000FF', accent: '#C0142C', slots: { 1: '#C0142C' } } as const
    for (const name of THEMES) {
      const stock = alarms(resolveTheme(undefined, name).tokens)
      for (const preset of PRESET_IDS) {
        expect(alarms(resolveTheme({ preset, ...own }, name).tokens)).toEqual(stock)
      }
    }
  })
})

describe('a heatmap', () => {
  it.each(PRESET_IDS.filter((id) => PRESETS[id].tint))(
    'of %s has the color of its series from the first step on, which is all an idle host shows',
    (preset) => {
      for (const name of THEMES) {
        const theme = resolveTheme({ preset }, name)
        for (const slot of SLOTS) {
          const [first] = heatRamp(theme, paint(theme, slot).color)
          expect(toLch(first.color).chroma, `${slot} by ${name}`).toBeGreaterThan(0.03)
        }
      }
    },
  )

  it('has five steps, darker by day and lighter by night, each with words that read', () => {
    for (const name of THEMES) {
      const theme = resolveTheme(undefined, name)
      for (const slot of SLOTS) {
        const steps = heatRamp(theme, paint(theme, slot).color)
        const lightness = steps.map(({ color }) => toLch(color).lightness)
        const ordered = [...lightness].sort((a, b) => (name === 'day' ? b - a : a - b))
        expect(lightness).toEqual(ordered)
        expect(new Set(lightness).size).toBe(5)
        for (const { color, on } of steps) expect(contrast(on, color)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})

describe('the style of an element', () => {
  it('holds the color and the grounds under the names the classes read', () => {
    const theme = resolveTheme(undefined, 'day')
    const { color, on, plot, band, part, onPart } = paint(theme, 1)
    expect(paintStyle(paint(theme, 1))).toEqual({
      '--c': color,
      '--on-c': on,
      '--part': part,
      '--on-part': onPart,
      '--plot': plot,
      '--band': band,
    })
    const steps = heatRamp(theme, color)
    expect(heatStyle(theme, color)).toMatchObject({
      '--heat-1': steps[0].color,
      '--on-heat-5': steps[4].on,
    })
  })
})
