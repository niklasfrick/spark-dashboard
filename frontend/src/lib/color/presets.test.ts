import { describe, expect, it } from 'vitest'
import { PANEL_DESCRIPTIONS, type PanelDescription } from '@/lib/dashboard/descriptions'
import { defaultSeries, hasHistory } from '@/lib/dashboard/forms'
import { overlaid } from '@/lib/dashboard/readings'
import {
  contrast,
  difference,
  fromLch,
  fromLinear,
  toLch,
  toLinear,
  type Hex,
  type Theme,
} from './oklch'
import { PRESET_IDS, PRESETS, SLOTS, type PresetId, type Slot } from './presets'
import { paint, resolveTheme, type ResolvedTheme } from './resolve'

// What a preset has to hold, checked on the shipped tables. The bounds are those
// the presets were searched with.

const presets = PRESET_IDS.flatMap((id) =>
  (['day', 'night'] as const).map((name) => [id, name] as const),
)
/** The presets that tell series apart by color. */
const colored = presets.filter(([id]) => !PRESETS[id].monochrome)

/** The least that is asked of a preset. One taken from a published palette keeps
 *  its colors where they can be read. By night those are pastels, so they are
 *  closer to gray, to each other and to the alarms, and its panels are lighter
 *  behind a critical header, which has its words and its icon in white. */
const least = (id: PresetId) =>
  PRESETS[id].family
    ? {
        ink: 4.5,
        crit: 2.4,
        chroma: 0.05,
        sharing: { all: 10, dichromat: 7 },
        next: 12,
        toAlarm: { warm: 10, other: 16 },
      }
    : {
        ink: 7,
        crit: 3,
        chroma: 0.1,
        sharing: { all: 15, dichromat: 8 },
        next: 15,
        toAlarm: { warm: 12, other: 18 },
      }

const themeOf = (preset: PresetId, name: Theme) => resolveTheme({ preset }, name)

/** What a protanope and a deuteranope see: Machado, Oliveira and Fernandes
 *  (2009), at full severity. */
const DICHROMATS = [
  [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
]
function seenBy(rows: number[][], color: Hex): Hex {
  const light = toLinear(color)
  const [r, g, b] = rows.map((row) => row.reduce((sum, share, i) => sum + share * light[i], 0))
  return fromLinear([r, g, b])
}

/** How far apart two colors are, and to the dichromat who sees them closest. */
function apart(a: Hex, b: Hex) {
  return {
    all: difference(a, b),
    dichromat: Math.min(
      ...DICHROMATS.map((rows) => difference(seenBy(rows, a), seenBy(rows, b))),
    ),
  }
}

function expectApart(a: Hex, b: Hex, least: ReturnType<typeof apart>, what: string) {
  const { all, dichromat } = apart(a, b)
  expect(all, what).toBeGreaterThanOrEqual(least.all)
  expect(dichromat, `${what}, to a dichromat`).toBeGreaterThanOrEqual(least.dichromat)
}

/** Of these no series with limits wears one. */
const WARM: readonly Slot[] = [1, 3, 6, 7]
/** The plots and bands of a theme, plain and in the tint of each of the eight. */
function groundsOf(theme: ResolvedTheme): Hex[] {
  const tinted = SLOTS.map((slot) => paint(theme, slot)).flatMap(({ plot, band }) => [plot, band])
  return [theme.tokens.plot, theme.tokens.band, theme.tokens.panel, ...tinted]
}

const descriptions = Object.entries(PANEL_DESCRIPTIONS) as [string, PanelDescription][]

/** The slots that share a plot before anyone picks series: lines over each
 *  other, and the parts of a stack. */
function sharedSlots(): Slot[][] {
  return descriptions.flatMap(([type, { series, parts }]) => {
    const slot = (id: string) => series.find((s) => s.id === id)!.color
    const shown = defaultSeries(type, 'line')
    const lines = series.filter((s) => shown.includes(s.id) && hasHistory(s))
    return [
      ...(lines.length > 1 && overlaid('line', lines) ? [lines.map(({ color }) => color)] : []),
      ...(parts ? [parts.series.map(slot)] : []),
    ]
  })
}

describe('every preset', () => {
  it.each(presets)('%s has eight named colors by %s', (id, name) => {
    expect(PRESETS[id].slotNames).toHaveLength(SLOTS.length)
    expect(PRESETS[id][name].slots).toHaveLength(SLOTS.length)
  })

  it.each(presets)('%s is readable by %s', (id, name) => {
    const theme = themeOf(id, name)
    const { tokens } = theme
    const lowest = (a: Hex, grounds: Hex[]) => Math.min(...grounds.map((b) => contrast(a, b)))
    const { page, panel } = tokens

    expect(lowest(tokens.ink, [page, ...groundsOf(theme)])).toBeGreaterThanOrEqual(least(id).ink)
    expect(lowest(tokens['ink-2'], [page, ...groundsOf(theme)])).toBeGreaterThanOrEqual(4.5)
    expect(lowest(tokens.edge, [panel])).toBeGreaterThanOrEqual(3)
    expect(lowest(tokens['on-select'], [tokens.select])).toBeGreaterThanOrEqual(4.5)
    expect(lowest(tokens['on-warn'], [tokens.warn])).toBeGreaterThanOrEqual(4.5)
    expect(lowest(tokens['on-crit'], [tokens.crit])).toBeGreaterThanOrEqual(4.5)
    expect(lowest(tokens.crit, [panel])).toBeGreaterThanOrEqual(least(id).crit)
  })
})

describe('the green of the status dot', () => {
  const hues = Array.from({ length: 24 }, (_, i) =>
    fromLch({ lightness: 0.6, chroma: 0.1, hue: i * 15 }),
  )
  it.each(presets)('has 3:1 on %s by %s, also on a ground of the operator’s own', (preset, name) => {
    for (const ground of [undefined, '#777777' as const, ...hues]) {
      const { ok, page, hover, press } = resolveTheme({ preset, ground }, name).tokens
      for (const under of [page, hover, press]) {
        expect(contrast(ok, under), `on ${under}`).toBeGreaterThanOrEqual(3)
      }
    }
  })
})

describe('Catppuccin', () => {
  const flavors = PRESET_IDS.map((id) => PRESETS[id]).filter(({ family }) => family === 'Catppuccin')

  it('has each of its flavors by name, Latte by day and a dark one by night', () => {
    expect(flavors.map(({ name }) => name)).toEqual([
      'Latte and Frappé',
      'Latte and Macchiato',
      'Latte and Mocha',
    ])
    for (const { day } of flavors) expect(day).toEqual(flavors[0].day)
    expect(new Set(flavors.map(({ night }) => night.panel)).size).toBe(3)
  })
})

describe('the eight colors of a preset', () => {
  it.each(colored)('%s are drawn as they are by %s', (id, name) => {
    const theme = themeOf(id, name)
    for (const slot of SLOTS) expect(paint(theme, slot).adjusted, `color ${slot}`).toBe(false)
  })

  it.each(colored)('%s have 3:1 by %s on every plot, band and panel, in any tint', (id, name) => {
    const theme = themeOf(id, name)
    for (const slot of SLOTS) {
      for (const ground of groundsOf(theme)) {
        const what = `color ${slot} on ${ground}`
        expect(contrast(theme.slots[slot], ground), what).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it.each(colored)('%s are colors and no grays by %s', (id, name) => {
    const { slots } = themeOf(id, name)
    for (const slot of SLOTS) {
      expect(toLch(slots[slot]).chroma, `color ${slot}`).toBeGreaterThan(least(id).chroma)
    }
  })

  it.each(colored)('%s can be told apart where they share a plot by %s', (id, name) => {
    const { slots } = themeOf(id, name)
    for (const shared of sharedSlots()) {
      shared.forEach((a, i) =>
        shared
          .slice(i + 1)
          .forEach((b) =>
            expectApart(slots[a], slots[b], least(id).sharing, `${a} and ${b}`),
          ),
      )
    }
  })

  it.each(colored)('%s and the next one of them can be told apart by %s', (id, name) => {
    const { slots } = themeOf(id, name)
    SLOTS.slice(1).forEach((slot, i) =>
      expectApart(
        slots[SLOTS[i]],
        slots[slot],
        { all: least(id).next, dichromat: 6 },
        `${SLOTS[i]} and ${slot}`,
      ),
    )
  })

  it.each(colored)('%s are no alarm color by %s, and nor is the accent', (id, name) => {
    const { slots, tokens } = themeOf(id, name)
    for (const alarm of ['warn', 'crit'] as const) {
      for (const slot of SLOTS) {
        // A dichromat can take a warm one for amber. That is why it is never on a
        // series with limits, and why an alarm also has an icon and words.
        const distance = WARM.includes(slot)
          ? { all: least(id).toAlarm.warm, dichromat: 0 }
          : { all: least(id).toAlarm.other, dichromat: slot === 5 ? 6 : 8 }
        expectApart(slots[slot], tokens[alarm], distance, `${slot} and ${alarm}`)
      }
      expect(difference(tokens.select, tokens[alarm]), `accent and ${alarm}`).toBeGreaterThan(17)
    }
  })
})

describe('a series', () => {
  it('wears no warm color where it has limits', () => {
    const limited = descriptions.flatMap(([, { series }]) => series.filter(({ limits }) => limits))
    expect(limited.map(({ id }) => id)).toEqual(
      expect.arrayContaining(['temp', 'power', 'cpu', 'used', 'kv']),
    )
    for (const { id, color } of limited) expect(WARM, id).not.toContain(color)
  })
})
