/** What a panel's own controls take of its header, in px. It lays out its value
 *  for what they leave, before any of them is drawn. */

import { textWidth } from '@/components/charts/labels'
import { formatRetainedSince } from '@/lib/format'

/** The icon of a quiet button, whose room reaches into the panel's padding. */
export const ICON_CONTROL_PX = 24

/** `LatencyModeControl`: its widest option, and the sides of a `Select`. */
export const latencyModeControlWidth = () => Math.ceil(textWidth('Average', false, 14)) + 43

/** `RetentionControl`: its date and the sides of that, or its icon. */
export const retentionControlWidth = (since: number, now: number, compact: boolean) =>
  compact ? ICON_CONTROL_PX : Math.ceil(textWidth(`Since ${formatRetainedSince(since, now)}`)) + 10
