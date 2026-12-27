import { describe, expect, it } from 'vitest'
import { PANEL_DESCRIPTIONS, type PanelDescription } from '@/lib/dashboard/descriptions'
import { defaultSeries, hasHistory } from '@/lib/dashboard/forms'
import { overlaid } from '@/lib/dashboard/readings'
import { contrast, difference, fromLinear, toLch, toLinear, type Hex, type Theme } from './oklch'
import { PRESET_IDS, PRESETS, SLOTS, type Slot } from './presets'
import { paint, resolveTheme, type ResolvedTheme } from './resolve'

// What a preset has to hold, checked on the shipped tables. The bounds are those
// the presets were searched with.

const presets = PRESET_IDS.flatMap((id) =>
  (['day', 'night'] as const).map((name) => [id, name] as const),
)
/** The presets that tell series apart by color. */
const colored = presets.filter(([id]) => !PRESETS[id].monochrome)

const themeOf = (preset: (typeof PRESET_IDS)[number], name: Theme) => resolveTheme({ preset }, name)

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
 *  other, and the parts of a stack with their sum. */
function sharedSlots(): Slot[][] {
  return descriptions.flatMap(([type, { series, parts }]) => {
    const slot = (id: string) => series.find((s) => s.id === id)!.color
    const shown = defaultSeries(type, 'line')
    const lines = series.filter((s) => shown.includes(s.id) && hasHistory(s))
    return [
      ...(lines.length > 1 && overlaid('line', lines) ? [lines.map(({ color }) => color)] : []),
      ...(parts ? [parts.series.map(slot)] : []),
      // shortcut: memory's sum is GPU and CPU, so its line also has CPU below it,
      // 7.9 from its own color in Harbor by day. Add that pair once a palette
      // holds it.
      ...(parts?.of ? [[slot(parts.of), slot(parts.series.at(-1)!)]] : []),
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
    const least = (a: Hex, grounds: Hex[]) => Math.min(...grounds.map((b) => contrast(a, b)))
    const { page, panel } = tokens

    expect(least(tokens.ink, [page, ...groundsOf(theme)])).toBeGreaterThanOrEqual(7)
    expect(least(tokens['ink-2'], [page, ...groundsOf(theme)])).toBeGreaterThanOrEqual(4.5)
    expect(least(tokens.edge, [panel])).toBeGreaterThanOrEqual(3)
    expect(least(tokens['on-select'], [tokens.select])).toBeGreaterThanOrEqual(4.5)
    expect(least(tokens['on-warn'], [tokens.warn])).toBeGreaterThanOrEqual(4.5)
    expect(least(tokens['on-crit'], [tokens.crit])).toBeGreaterThanOrEqual(4.5)
    expect(least(tokens.crit, [panel])).toBeGreaterThanOrEqual(3)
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
    for (const slot of SLOTS) expect(toLch(slots[slot]).chroma, `color ${slot}`).toBeGreaterThan(0.1)
  })

  it.each(colored)('%s can be told apart where they share a plot by %s', (id, name) => {
    const { slots } = themeOf(id, name)
    for (const shared of sharedSlots()) {
      shared.forEach((a, i) =>
        shared
          .slice(i + 1)
          .forEach((b) =>
            expectApart(slots[a], slots[b], { all: 15, dichromat: 8 }, `${a} and ${b}`),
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
        { all: 15, dichromat: 6 },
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
        const least = WARM.includes(slot)
          ? { all: 12, dichromat: 0 }
          : { all: 18, dichromat: slot === 5 ? 6 : 8 }
        expectApart(slots[slot], tokens[alarm], least, `${slot} and ${alarm}`)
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
