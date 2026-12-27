/**
 * The colors an operator chose, as the document holds them.
 *
 * A series has three places to take its color from, and the most specific wins:
 * the panel's own `colors`, then the document's `colors.series`, which holds
 * wherever that series is shown, then the slot its description gives it, which
 * the preset fills. A choice is stored as it was picked. What it takes to keep
 * it readable by day and by night is worked out when it is drawn
 * (`lib/color/resolve`), and never stored.
 *
 * Reading is tolerant like the rest of the document: an entry that is no color
 * is dropped alone. One for a series this build does not know is kept, because
 * the build that wrote it will want it.
 */

import { parseHex, type Hex } from '@/lib/color/oklch'
import { DEFAULT_PRESET, PRESET_IDS, SLOTS, type PresetId, type Slot } from '@/lib/color/presets'
import { panelDescription } from './descriptions'
import { familyOf } from './forms'
import { isRecord } from './json'
import type { DashboardPanel } from './schema'

/** One of the preset's eight by number, or a color of the operator's own. */
export type ColorChoice = Slot | Hex

/** By series id (`colorId`). */
export type SeriesColors = Record<string, ColorChoice>

/** What the operator chose for the whole dashboard. */
export interface DashboardColors {
  preset: PresetId
  /** Gives the grounds its hue, and its chroma up to a limit. */
  ground?: Hex
  accent?: Hex
  /** Own colors in place of some of the preset's eight. */
  slots?: Partial<Record<Slot, Hex>>
  /** By panel type and series id: `engine-latency.queue`. */
  series?: SeriesColors
}

/** What of a panel its colors depend on. */
export type ColoredPanel = Pick<DashboardPanel, 'type' | 'colors'>

/** Where a series has its color from. */
export type ColorLevel = 'panel' | 'everywhere' | 'preset'

/** What a series' color is stored under: its id. The members of a family are
 *  one quantity many times over, so they share one. */
function colorId(type: string, seriesId: string): string {
  const description = panelDescription(type)
  return description && familyOf(description) ? '*' : seriesId
}

function everywhereKey(type: string, seriesId: string): string {
  return `${type}.${colorId(type, seriesId)}`
}

/** The slot a series wears until the operator picks another color. */
export function presetSlot(type: string, seriesId: string): Slot {
  const description = panelDescription(type)
  if (!description) return 1
  const traits = familyOf(description) ?? description.series.find(({ id }) => id === seriesId)
  return traits?.color ?? 1
}

/** The color of a series in a panel, by the three levels. */
export function chosenColor(
  colors: DashboardColors | undefined,
  panel: ColoredPanel,
  seriesId: string,
): ColorChoice {
  return (
    panel.colors?.[colorId(panel.type, seriesId)] ??
    colors?.series?.[everywhereKey(panel.type, seriesId)] ??
    presetSlot(panel.type, seriesId)
  )
}

/** Which of the three levels `chosenColor` answers from. */
export function colorLevel(
  colors: DashboardColors | undefined,
  panel: ColoredPanel,
  seriesId: string,
): ColorLevel {
  if (panel.colors?.[colorId(panel.type, seriesId)] !== undefined) return 'panel'
  return colors?.series?.[everywhereKey(panel.type, seriesId)] === undefined
    ? 'preset'
    : 'everywhere'
}

/** The preset, the ground or the accent changed. Undefined puts one back to the
 *  preset's. */
export function changeColors(
  colors: DashboardColors | undefined,
  change: Partial<Pick<DashboardColors, 'preset' | 'ground' | 'accent'>>,
): DashboardColors {
  return tidy({ ...(colors ?? DEFAULT_COLORS), ...change })
}

/** One of the eight changed. Undefined puts it back to the preset's. */
export function setSlotColor(
  colors: DashboardColors | undefined,
  slot: Slot,
  color: Hex | undefined,
): DashboardColors {
  return tidy({ ...(colors ?? DEFAULT_COLORS), slots: { ...colors?.slots, [slot]: color } })
}

/** A series' color wherever it is shown. Undefined puts it back to its slot. */
export function setSeriesColor(
  colors: DashboardColors | undefined,
  type: string,
  seriesId: string,
  color: ColorChoice | undefined,
): DashboardColors {
  const series = withEntry(colors?.series, everywhereKey(type, seriesId), color)
  return tidy({ ...(colors ?? DEFAULT_COLORS), series })
}

/** A panel's own colors with that of one series changed. */
export function withPanelColor(
  panel: ColoredPanel,
  seriesId: string,
  color: ColorChoice | undefined,
): SeriesColors | undefined {
  return withEntry(panel.colors, colorId(panel.type, seriesId), color)
}

export function readColors(raw: unknown): DashboardColors | undefined {
  if (!isRecord(raw)) return undefined
  const slots = isRecord(raw.slots) ? raw.slots : {}
  return writeColors({
    preset: PRESET_IDS.find((id) => id === raw.preset) ?? DEFAULT_PRESET,
    ground: parseHex(raw.ground),
    accent: parseHex(raw.accent),
    slots: Object.fromEntries(SLOTS.map((slot) => [slot, parseHex(slots[slot])])),
    series: readSeriesColors(raw.series),
  })
}

/** The colors as they are stored: none where nothing differs from the default. */
export function writeColors(colors: DashboardColors | undefined): DashboardColors | undefined {
  if (!colors) return undefined
  const written = tidy(colors)
  return written.preset === DEFAULT_PRESET && Object.keys(written).length === 1 ? undefined : written
}

/** Whether two sets of colors would be stored alike. */
export function sameColors(
  a: DashboardColors | undefined,
  b: DashboardColors | undefined,
): boolean {
  return JSON.stringify(writeColors(a)) === JSON.stringify(writeColors(b))
}

/** Both kinds of map by series. None when no entry in it is a color. */
export function readSeriesColors(raw: unknown): SeriesColors | undefined {
  if (!isRecord(raw)) return undefined
  return sorted(
    Object.entries(raw).map(([key, value]) => [
      key,
      SLOTS.find((slot) => slot === value) ?? parseHex(value),
    ]),
  )
}

const DEFAULT_COLORS: DashboardColors = { preset: DEFAULT_PRESET }

function withEntry(
  colors: SeriesColors | undefined,
  key: string,
  color: ColorChoice | undefined,
): SeriesColors | undefined {
  return sorted([...Object.entries(colors ?? {}).filter(([other]) => other !== key), [key, color]])
}

/** The entries that hold a color, in one order whoever added them when, so that
 *  equal choices are written alike. */
function sorted<T extends ColorChoice>(
  entries: readonly (readonly [string, T | undefined])[],
): Record<string, T> | undefined {
  const held = entries.filter((entry): entry is [string, T] => entry[1] !== undefined)
  if (held.length === 0) return undefined
  return Object.fromEntries(held.sort(([a], [b]) => (a < b ? -1 : 1)))
}

function tidy({ preset, ground, accent, slots, series }: DashboardColors): DashboardColors {
  const own = sorted(Object.entries(slots ?? {}))
  return {
    preset,
    ...(ground && { ground }),
    ...(accent && { accent }),
    ...(own && { slots: own }),
    ...(series && { series }),
  }
}
