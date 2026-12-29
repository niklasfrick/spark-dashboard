import { FIGURES_MIN_PX, FIGURE_CELL_GAP_PX, figureGrid, panelDensity } from '../panels/mode'
import { FIGURE_MIN_PX, figureThatFits, type LayoutProps } from './figure'

/** The low, peak and average under a figure, and the space over them. */
const STATS = { px: 36, largePx: 48, gap: 0.06, minPanelHeight: 150 }

/** One value read from far away. `statsPx` is 0 where it has none under it. */
export function oneFigure({ readings: [reading], size, panel }: LayoutProps) {
  const large = panelDensity(panel) === 'large'
  const gap = Math.round(panel.height * STATS.gap)
  const statsPx =
    reading.history === null || panel.height < STATS.minPanelHeight
      ? 0
      : large
        ? STATS.largePx
        : STATS.px
  const room = size.height - (statsPx && statsPx + gap)
  const { width } = size
  const unitShare = 0.28
  const figure = figureThatFits(
    reading,
    // Six pixels of a plate, above and below the digits.
    { width, height: Math.min(Math.max(FIGURE_MIN_PX, panel.height * 0.44), room - 6) },
    unitShare,
  )
  return { columns: 1, width, figure, unitShare, large, gap, statsPx }
}

/** A tile per reading, `width` px wide. */
export function severalFigures({ readings, size }: Pick<LayoutProps, 'readings' | 'size'>) {
  const { columns, rows } = figureGrid(readings, size) ?? { columns: 1, rows: 1 }
  const width = size.width / columns - FIGURE_CELL_GAP_PX
  const height = (size.height / rows) * 0.5
  const unitShare = 0.36
  // One size for all of them: a larger figure would read as a larger value.
  const figure = Math.max(
    FIGURES_MIN_PX,
    Math.min(
      ...readings
        .filter(({ now }) => now.state !== 'not-reported')
        .map((reading) => figureThatFits(reading, { width, height }, unitShare)),
    ),
  )
  return { columns, rows, width, figure, unitShare }
}
