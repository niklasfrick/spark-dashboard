/** From what the operator chose to what is drawn: every token of a theme, and
 *  the color of one series on the ground it stands on. */

import { chosenColor, type ColorChoice, type ColoredPanel, type DashboardColors } from '@/lib/dashboard/colors'
import { difference, fitColor, fromLch, mix, onColor, tintGround, toLch, type Hex, type Theme } from './oklch'
import {
  ALARM,
  DEFAULT_PRESET,
  PRESETS,
  SLOTS,
  type AlarmToken,
  type GroundToken,
  type PresetToken,
  type Slot,
  type Tint,
} from './presets'

/** One theme of the dashboard's colors. */
export interface ResolvedTheme {
  name: Theme
  /** What `<html>` wears, as `--page` and so on. */
  tokens: Record<PresetToken | AlarmToken, Hex>
  /** The accent had to be darkened or lightened for the words on it. */
  accentAdjusted: boolean
  /** The accent looks like an alarm color, so it is worn as an edge: only an alarm
   *  is filled in one. */
  accentAsEdge: boolean
  /** The eight as chosen. `paint` makes one readable. */
  slots: Record<Slot, Hex>
  tint: Tint
  /** What a line can lie on besides its own tint, of the grounds closest to it in
   *  lightness: the darkest by day, the lightest by night. */
  lineGrounds: readonly Hex[]
}

/** A color ready to draw with. */
export interface Paint {
  color: Hex
  /** Words on it. */
  on: Hex
  /** It is darker or lighter than what was chosen, to be readable. */
  adjusted: boolean
  /** The grounds of a plot that this color leads. */
  plot: Hex
  band: Hex
  /** The same as a part of a stack, and words on that. */
  part: Hex
  onPart: Hex
}

/** Contrast of a line with its ground, and of words with their fill. */
const LINE_CONTRAST = 3
const TEXT_CONTRAST = 4.5
/** What a part of a stack has of its color by day. It covers a lot of ground, and
 *  a solid one by day is the heaviest thing on the page. */
const PART_SHARE = 0.62
/** Closer than this and two colors are hard to tell apart. */
export const NEAR = 15
const NO_TINT: Tint = { plot: 0, band: 0 }
/** All around the hues: over another series a line lies on that one's tint, and
 *  that may be of any color too. */
const ANY_HUE = Array.from({ length: 24 }, (_, i) =>
  fromLch({ lightness: 0.6, chroma: 0.1, hue: i * 15 }),
)

export function resolveTheme(colors: DashboardColors | undefined, name: Theme): ResolvedTheme {
  const preset = PRESETS[colors?.preset ?? DEFAULT_PRESET]
  const { slots, select, ...plain } = preset[name]
  const grounds = colors?.ground ? { ...plain, ...groundRamp(plain, colors.ground, name) } : plain
  const tint = preset.tint?.[name] ?? NO_TINT
  const closest = name === 'day' ? 'plot' : 'band'
  const accent = fitColor(colors?.accent ?? select, [grounds['on-select']], name, TEXT_CONTRAST)
  const alarm = ALARM[name]
  return {
    name,
    tokens: { ...grounds, select: accent.color, ...alarm },
    accentAdjusted: accent.adjusted,
    accentAsEdge: [alarm.crit, alarm.warn].some((color) => difference(accent.color, color) < NEAR),
    slots: Object.fromEntries(
      SLOTS.map((slot) => [slot, colors?.slots?.[slot] ?? slots[slot - 1]]),
    ) as Record<Slot, Hex>,
    tint,
    lineGrounds: [
      grounds.panel,
      grounds[closest],
      ...ANY_HUE.map((hue) => tintGround(grounds[closest], hue, tint[closest], name)),
    ],
  }
}

/** The share of a ground's chroma each token has. */
const CHROMA_SHARE: Record<Theme, Record<GroundToken, number>> = {
  day: {
    page: 1, panel: 0.72, plot: 0.95, band: 0.45, hover: 0.9,
    press: 1.05, rule: 1.1, edge: 0.9, ink: 0.5, 'ink-2': 0.7,
  },
  night: {
    page: 0.8, panel: 1, plot: 0.9, band: 1.15, hover: 1.1,
    press: 1.1, rule: 1.1, edge: 0.8, ink: 0.45, 'ink-2': 0.7,
  },
}
/** More than this and a ground competes with what is drawn on it. */
const GROUND_CHROMA = 0.045

/** The grounds in the hue of `seed`. Each is as light as the preset's, so that
 *  text on them reads as well whatever the seed. */
function groundRamp(preset: Record<GroundToken, Hex>, seed: Hex, name: Theme) {
  const { chroma, hue } = toLch(seed)
  const shares = Object.entries(CHROMA_SHARE[name]) as [GroundToken, number][]
  const ramp = Object.fromEntries(
    shares.map(([token, share]) => [
      token,
      fromLch({
        lightness: toLch(preset[token]).lightness,
        chroma: Math.min(chroma, GROUND_CHROMA) * share,
        hue,
      }),
    ]),
  ) as Record<GroundToken, Hex>
  return { ...ramp, 'on-select': name === 'day' ? ramp.band : ramp.plot }
}

/** A choice as it is drawn in this theme. */
export function paint(theme: ResolvedTheme, choice: ColorChoice): Paint {
  const { name, tokens, slots, tint, lineGrounds } = theme
  const chosen = typeof choice === 'number' ? slots[choice] : choice
  const plot = tintGround(tokens.plot, chosen, tint.plot, name)
  const band = tintGround(tokens.band, chosen, tint.band, name)
  const grounds = [name === 'day' ? plot : band, ...lineGrounds]
  const { color, adjusted } = fitColor(chosen, grounds, name, LINE_CONTRAST)
  // Lightened by day where its name, which is in ink, would not read.
  const part =
    name === 'day'
      ? fitColor(mix(tokens.band, color, PART_SHARE), [tokens.ink], 'night', TEXT_CONTRAST).color
      : color
  return {
    color,
    on: onColor(color),
    adjusted,
    plot,
    band,
    part,
    onPart: name === 'day' ? tokens.ink : onColor(color),
  }
}

/** The color of a series in a panel, by the three levels. */
export function seriesColor(
  theme: ResolvedTheme,
  colors: DashboardColors | undefined,
  panel: ColoredPanel,
  seriesId: string,
): Paint {
  return paint(theme, chosenColor(colors, panel, seriesId))
}

/** Five steps of one color, for a heatmap and cells. More is darker by day and
 *  lighter by night. */
export function heatRamp(theme: ResolvedTheme, color: Hex): readonly { color: Hex; on: Hex }[] {
  const { name, tokens, tint } = theme
  const { chroma, hue } = toLch(color)
  // From the tinted ground: a bare one takes the color out of the first steps.
  const [least, most] =
    name === 'day'
      ? [
          mix(tintGround(tokens.band, color, tint.band, name), color, 0.2),
          fromLch({ lightness: 0.32, chroma: chroma * 0.8, hue }),
        ]
      : [
          mix(tintGround(tokens.plot, color, tint.plot, name), color, 0.28),
          fromLch({ lightness: 0.86, chroma: chroma * 0.75, hue }),
        ]
  return [0, 0.25, 0.5, 0.75, 1].map((share) => {
    const step = mix(least, most, share)
    return { color: step, on: onColor(step) }
  })
}

type Variables = Record<`--${string}`, Hex>

/** For the `style` of the element that draws a series: `--c` and `--on-c`, the
 *  same for a part of a stack, and the grounds `fill-plot` and `fill-band` take
 *  inside it. */
export function paintStyle({ color, on, plot, band, part, onPart }: Paint): Variables {
  return {
    '--c': color,
    '--on-c': on,
    '--part': part,
    '--on-part': onPart,
    '--plot': plot,
    '--band': band,
  }
}

/** For the `style` of a heatmap or cells: what `fill-heat-1` and `--on-heat-1`
 *  to 5 are inside it. */
export function heatStyle(theme: ResolvedTheme, color: Hex): Variables {
  return Object.fromEntries(
    heatRamp(theme, color).flatMap((step, i) => [
      [`--heat-${i + 1}`, step.color],
      [`--on-heat-${i + 1}`, step.on],
    ]),
  )
}
