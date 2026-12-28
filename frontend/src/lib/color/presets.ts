/**
 * The color presets. Every value is in `presets.json`, and so are their names,
 * their order and which one is the default. After a change there, `npm run
 * colors` writes the default's to the stylesheet and the page.
 *
 * The Catppuccin ones have the values of its palette 1.8.0
 * (https://github.com/catppuccin/palette, MIT). DESIGN.md lists the five that are
 * changed. The license is in `public/licenses/catppuccin-mit.txt`.
 *
 * **The preset ids are persisted**, in the configuration's `colors`. Adding,
 * renaming or removing one bumps `DASHBOARD_SCHEMA_VERSION`, which says why.
 */

import type { Hex, Theme } from './oklch'
import data from './presets.json'

export type PresetId = keyof typeof data.presets

/** The eight series colors of a preset, by number. */
export const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8] as const
export type Slot = (typeof SLOTS)[number]

/** The grounds, the ink on them, and the accent. */
export type GroundToken =
  | 'page'
  | 'panel'
  | 'plot'
  | 'band'
  | 'hover'
  | 'press'
  | 'rule'
  | 'edge'
  | 'ink'
  | 'ink-2'
export type PresetToken = GroundToken | 'select' | 'on-select'
/** `ok` is for the status dot alone. */
export type AlarmToken = 'warn' | 'on-warn' | 'crit' | 'on-crit' | 'ok'

export type Tint = Record<'plot' | 'band', number>

export interface Preset {
  name: string
  /** The published palette it is taken from, which its name is found under. Its
   *  name then says the variant by day and the one by night. */
  family?: string
  /** The chroma a plot and its band take in the hue of their series. Absent,
   *  they are plain. */
  tint?: Record<Theme, Tint>
  /** Grays: its series are told apart by name, so nothing holds them apart. */
  monochrome?: true
  /** What each of the eight is called, first to last. */
  slotNames: readonly string[]
  day: PresetTokens
  night: PresetTokens
}
export type PresetTokens = Record<PresetToken, Hex> & { slots: readonly Hex[] }

export const PRESETS = data.presets as unknown as Record<PresetId, Preset>
/** In the order they are offered. */
export const PRESET_IDS = Object.keys(PRESETS) as PresetId[]
export const DEFAULT_PRESET = data.default as PresetId
/** The same in every preset, and never the operator's to change. */
export const ALARM = data.alarm as Record<Theme, Record<AlarmToken, Hex>>
