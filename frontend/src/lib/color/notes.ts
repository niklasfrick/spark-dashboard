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
import { NEAR, paint, resolveTheme, type ResolvedTheme } from './resolve'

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
  const edges = themes.filter(({ accentAsEdge }) => accentAsEdge)
  const when = edges.length === 1 ? ` by ${edges[0].name}` : ''
  return [
    ...adjustedNotes(
      themes.map(({ accentAdjusted }) => accentAdjusted),
      'the words on it stay readable',
    ),
    ...(colors?.accent
      ? alarmNote(
          themes,
          ({ tokens }) => tokens.select,
          `Buttons and the current page have it as an edge${when}, so only an alarm is filled.`,
        )
      : []),
  ]
}

/** More than this in the settings of a panel and nobody reads them. */
const MOST = 2

/** On the color of a series in a panel, whichever level it is from. The most
 *  useful come first. */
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
    // One of the eight has had its word on alarms where the operator made it.
    ...lineNotes(themes, choice, typeof choice === 'string'),
    ...(near.length > 0
      ? [`Hard to tell from ${anyOf.format(near.map(({ label }) => label))} in this panel.`]
      : []),
  ].slice(0, MOST)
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
    ...(own ? alarmNote(themes, (theme) => paint(theme, choice).color) : []),
  ]
}

function adjustedNotes([day, night]: readonly boolean[], so: string): readonly string[] {
  if (day && night) return [`Darkened for Day and lightened for Night, so ${so}.`]
  if (day) return [`Darkened for Day, so ${so}.`]
  return night ? [`Lightened for Night, so ${so}.`] : []
}

/** On the alarm color it is closest to, where it is close to one. */
function alarmNote(
  themes: readonly ResolvedTheme[],
  colorIn: (theme: ResolvedTheme) => Hex,
  so = 'An alarm still shows by its plate, icon and words.',
): readonly string[] {
  const from = (alarm: 'crit' | 'warn') =>
    Math.min(...themes.map((theme) => difference(colorIn(theme), theme.tokens[alarm])))
  const [crit, warn] = [from('crit'), from('warn')]
  if (Math.min(crit, warn) >= NEAR) return []
  const which = crit <= warn ? 'critical red' : 'warning amber'
  return [`Close to the ${which}. ${so}`]
}
