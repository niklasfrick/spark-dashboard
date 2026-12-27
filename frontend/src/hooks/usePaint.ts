import { paint, type Paint, type ResolvedTheme } from '@/lib/color/resolve'
import type { ColorChoice } from '@/lib/dashboard/colors'
import { useColors } from './useColors'
import { useConnectionLost } from './useConnectionLost'

/** Every chart asks with every sample, and to darken a color until it reads takes
 *  a while. */
const PAINTED = new WeakMap<ResolvedTheme, Map<ColorChoice, Paint>>()

function painted(theme: ResolvedTheme, choice: ColorChoice): Paint {
  let known = PAINTED.get(theme)
  if (!known) PAINTED.set(theme, (known = new Map()))
  let drawn = known.get(choice)
  if (!drawn) known.set(choice, (drawn = paint(theme, choice)))
  return drawn
}

/** How a series is drawn: in its color, or in gray once the connection is lost,
 *  when nothing is known about now. */
export function usePaint(): (choice: ColorChoice) => Paint {
  const { theme } = useColors()
  const lost = useConnectionLost()
  return (choice) => painted(theme, lost ? theme.tokens['ink-2'] : choice)
}
