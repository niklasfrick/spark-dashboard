/** What the operator is told about a color they chose. Nothing is refused, and
 *  nothing is changed without a word. */

import {
  chosenColor,
  colorLevel,
  type ColorChoice,
  type ColoredPanel,
  type DashboardColors,
} from '@/lib/dashboard/colors'
import { panelDescription } from '@/lib/dashboard/descriptions'
import { shownSeries } from '@/lib/dashboard/forms'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { difference, type Hex } from './oklch'
import { DEFAULT_PRESET, PRESETS, type Slot } from './presets'
import { paint, resolveTheme, type ResolvedTheme } from './resolve'

/** Closer than this and two colors are hard to tell apart. */
const NEAR = 15

const anyOf = new Intl.ListFormat('en-US', { type: 'disjunction' })

/** What a color is called: as its preset has it, or by its hex once it is the
 *  operator's own. */
export function colorName(colors: DashboardColors | undefined, choice: ColorChoice): string {
  if (typeof choice === 'string') return choice
  return (
    colors?.slots?.[choice] ??
    PRESETS[colors?.preset ?? DEFAULT_PRESET].slotNames[choice - 1]
  )
}

/** On one of the eight, changed for the whole dashboard. */
export function slotNotes(colors: DashboardColors | undefined, slot: Slot): readonly string[] {
  return lineNotes(themesOf(colors), slot, isOwn(colors, slot))
}

export function accentNotes(colors: DashboardColors | undefined): readonly string[] {
  const themes = themesOf(colors)
  return [
    ...adjustedNotes(
      themes.map(({ accentAdjusted }) => accentAdjusted),
      'the words on it stay readable',
    ),
    ...(colors?.accent ? alarmNotes(themes, ({ tokens }) => tokens.select) : []),
  ]
}

/** On the color of a series in a panel, whichever level it is from. */
export function seriesNotes(
  colors: DashboardColors | undefined,
  panel: Pick<DashboardPanel, 'type' | 'form' | 'series' | 'colors'>,
  seriesId: string,
): readonly string[] {
  const themes = themesOf(colors)
  const own = pickedBy(colors, panel, seriesId)
  const choice = chosenColor(colors, panel, seriesId)
  const shown = shownSeries(panel)
  const near = (panelDescription(panel.type)?.series ?? []).filter(
    ({ id }) =>
      id !== seriesId &&
      shown.includes(id) &&
      // Two of a preset's own are as far apart as its designer could get them.
      (own || pickedBy(colors, panel, id)) &&
      themes.some(
        (theme) =>
          difference(
            paint(theme, choice).color,
            paint(theme, chosenColor(colors, panel, id)).color,
          ) < NEAR,
      ),
  )
  return [
    ...lineNotes(themes, choice, isOwn(colors, choice)),
    ...(near.length > 0
      ? [`Hard to tell from ${anyOf.format(near.map(({ label }) => label))} in this panel.`]
      : []),
  ]
}

const themesOf = (colors: DashboardColors | undefined) =>
  [resolveTheme(colors, 'day'), resolveTheme(colors, 'night')] as const

/** Whether the operator made this color, rather than the preset. */
function isOwn(colors: DashboardColors | undefined, choice: ColorChoice): boolean {
  return typeof choice === 'string' || colors?.slots?.[choice] !== undefined
}

function pickedBy(colors: DashboardColors | undefined, panel: ColoredPanel, id: string): boolean {
  return (
    colorLevel(colors, panel, id) !== 'preset' || isOwn(colors, chosenColor(colors, panel, id))
  )
}

function lineNotes(
  themes: ReturnType<typeof themesOf>,
  choice: ColorChoice,
  own: boolean,
): readonly string[] {
  return [
    ...adjustedNotes(
      themes.map((theme) => paint(theme, choice).adjusted),
      'a line stays readable on its plot',
    ),
    ...(own ? alarmNotes(themes, (theme) => paint(theme, choice).color) : []),
  ]
}

function adjustedNotes([day, night]: readonly boolean[], so: string): readonly string[] {
  return [
    ...(day ? [`Darkened for Day, so ${so}.`] : []),
    ...(night ? [`Lightened for Night, so ${so}.`] : []),
  ]
}

function alarmNotes(
  themes: readonly ResolvedTheme[],
  colorIn: (theme: ResolvedTheme) => Hex,
): readonly string[] {
  const near = (alarm: 'crit' | 'warn') =>
    themes.some((theme) => difference(colorIn(theme), theme.tokens[alarm]) < NEAR)
  const still = 'An alarm still shows by its plate, icon and words.'
  return [
    ...(near('crit') ? [`Close to the critical red. ${still}`] : []),
    ...(near('warn') ? [`Close to the warning amber. ${still}`] : []),
  ]
}
