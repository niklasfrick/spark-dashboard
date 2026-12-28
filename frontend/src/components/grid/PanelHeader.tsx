import { TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { textWidth } from '@/components/charts/labels'
import { StateIcon } from '@/components/ui/StateIcon'
import { useConnectionLost } from '@/hooks/useConnectionLost'
import type { ElementSize } from '@/hooks/useElementSize'
import { usePaint } from '@/hooks/usePaint'
import type { Hex } from '@/lib/color/oklch'
import { excursionSentence, formatHeld, type Excursion } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { cn } from '@/lib/utils'
import { longestText, readingText, reservedWidth } from './forms/figure'
import { Value, Words } from './forms/Value'
import type { PanelHeader as Header } from './panelFrame'
import {
  EACH_MIN_PX,
  FIGURES_BESIDE_PX,
  FIGURES_GAP_PX,
  FIGURE_ROW_PX,
  FRAME,
  HEADER_GAP_PX,
  PLATE_PX,
  SERIES_KEY_PX,
  SMALL_FIGURES_PX,
  besideFigure,
  controlsWidth,
  eachFigurePx,
  eachWidths,
  headerFigure,
  panelDensity,
  rowFigurePx,
  saysUnit,
  subtitlePx,
  type Density,
} from './panels/mode'

/** Room a title keeps beside several figures, which shrink to leave it. */
const TITLE_MIN_PX = 190
/** They shrink to this and no further to show a long source whole. */
const EACH_SOURCED_PX = 20

/** Under this panel width a state says what it is, and not of which series or
 *  for how long. */
const DURATION_MIN_PX = 300

/** The least a value shrinks to beside the buttons of edit mode. */
const EDITED_MIN_PX = 20

/**
 * The top of a panel: its name, then what it is read from or, while a value is
 * outside its limits, which one and since when; and the values the form below
 * leaves to it. A critical value fills all of it.
 *
 * Its height is `FRAME`'s, the same in every state, so nothing under it moves
 * when a limit is crossed.
 */
export function PanelHeader({
  title,
  header,
  size,
  controls,
}: {
  title: string
  /** Null while the content has nothing to say. */
  header: Header | null
  size: ElementSize
  /** The frame's own buttons, in edit mode. */
  controls?: ReactNode
}) {
  const density = panelDensity(size)
  const frame = FRAME[density]
  const small = density === 'small'
  const { figures = 'none', readings = [], keys = 'line' } = header ?? {}
  const outside = header?.excursions ?? []
  const worst = outside[0]
  const critical = worst?.state.level === 'critical'

  const roomy = size.width === 0 || size.width >= DURATION_MIN_PX
  const frameButtons = controls ? controlsWidth(size) + HEADER_GAP_PX : 0
  // A small panel has none.
  const actions = (!small && header?.actionsWidth) || 0
  const one =
    figures === 'one' && readings.length > 0
      ? headerFigure(title, readings[0], size, actions)
      : null
  // Edit mode has less room beside the title, and nothing may move for it. The
  // value shrinks into what there is, or waits until the buttons are gone.
  const px =
    one && !one.under && controls
      ? besideFigure(title, readings[0], size, EDITED_MIN_PX, frameButtons)
      : one?.px
  const taken = controls ? frameButtons : actions && actions + HEADER_GAP_PX
  const beside = one
    ? !one.under
    : figures !== 'rows' && (small || size.width >= FIGURES_BESIDE_PX || size.width === 0)
  const values =
    one ? (
      px && (
        <HeaderValue
          reading={readings[0]}
          size={px}
          unitless={one.unitless}
          outside={outside}
          critical={critical}
        />
      )
    ) : figures === 'rows' ? (
      <HeaderRows readings={readings} keys={keys} width={size.width - 2 * frame.padX} />
    ) : figures === 'each' && readings.length > 0 ? (
      <HeaderValues
        readings={readings}
        density={density}
        keys={keys}
        room={size.width - 2 * frame.padX - (beside ? taken : 0)}
        titles={beside ? Math.max(TITLE_MIN_PX, sourceWidth(header, density)) + HEADER_GAP_PX : 0}
      />
    ) : null
  // In a small panel several values share a line under the title.
  const under = Boolean(values) && (!beside || (small && figures === 'each'))

  // The fill reaches the panel's edges and into the gap below, out of space
  // the header has in every state.
  const bleed = Math.floor(frame.gap / 2)
  return (
    <div
      data-panel-header
      data-critical={critical || undefined}
      className={cn(
        'shrink-0 transition-colors duration-200 ease-out motion-reduce:transition-none',
        critical && 'bg-crit text-on-crit',
      )}
      style={{
        margin: `-${frame.padY}px -${frame.padX}px ${frame.gap - bleed}px`,
        padding: `${frame.padY}px ${frame.padX}px ${bleed}px`,
      }}
    >
      <div
        className="flex items-start justify-between"
        style={{ gap: HEADER_GAP_PX, minHeight: one && !one.under ? one.px : undefined }}
      >
        <div className="relative min-w-0 flex-1">
          <h3
            // The icon takes its room from the end of the title, which stays put.
            title={title}
            className={cn('truncate', small && worst && 'pr-[19px]')}
            style={{ lineHeight: `${frame.title}px`, fontSize: frame.titlePx }}
          >
            {title}
          </h3>
          {small && worst && (
            <div className="absolute top-0 right-0 flex items-center" style={{ height: frame.title }}>
              <StateIcon level={worst.state.level} />
            </div>
          )}
          <Source
            header={header}
            density={density}
            hidden={small || worst !== undefined}
            roomy={roomy}
          />
          {worst && (
            <StateLine
              worst={worst}
              // The plate below says which.
              named={header?.several === true && roomy}
              at={header?.at}
              density={density}
              timed={roomy}
            />
          )}
        </div>
        {/* As high as the titles whatever their own height, and gone while the
            panel is edited, when the frame's own buttons need the room. */}
        {!small && !controls && header?.actions && (
          <div
            className="flex shrink-0 items-center"
            style={{ height: frame.title + frame.subtitle }}
          >
            {header.actions}
          </div>
        )}
        {!under && values}
        {controls}
      </div>
      {under && <div className={small ? 'mt-0.5' : 'mt-1.5'}>{values}</div>}
    </div>
  )
}

const SUBTITLE_SIZE = (density: Density) => (density === 'large' ? 'text-sm' : 'text-xs')

function sourceWidth(header: Header | null, density: Density): number {
  if (!header?.source) return 0
  const { source, logo, warning } = header
  const marks = [logo, warning].filter(Boolean).length * MARK_PX
  return Math.ceil(textWidth(source, false, subtitlePx(density))) + marks
}
/** The mark before a source, with its gap. */
const MARK_PX = 18

/** What the numbers are read from. Out of sight it still names them to a screen
 *  reader. */
function Source({
  header,
  density,
  hidden,
  roomy,
}: {
  header: Header | null
  density: Density
  hidden: boolean
  /** Both the verdict and the name fit. */
  roomy: boolean
}) {
  if (!header?.source) return null
  const { source, detail, sourceTitle = source, verdict, logo, warning } = header
  return (
    <p
      title={[verdict, sourceTitle, detail].filter(Boolean).join(', ')}
      className={cn(
        hidden ? 'sr-only' : 'flex min-w-0 items-center gap-1 text-ink-2',
        SUBTITLE_SIZE(density),
      )}
      style={hidden ? undefined : { lineHeight: `${FRAME[density].subtitle}px` }}
    >
      {/* The mark stands before the name it goes with, or not at all. */}
      {logo && !verdict && (
        <img
          src={logo.url}
          alt={logo.alt}
          referrerPolicy="no-referrer"
          className="size-3.5 shrink-0 rounded-[2px] object-cover grayscale"
          onError={(event) => {
            event.currentTarget.style.display = 'none'
          }}
        />
      )}
      {warning && <TriangleAlert aria-label={warning} className="size-3.5 text-ink" />}
      {/* The name gives way to what follows it, which is of the value. */}
      <span className="truncate">
        {verdict && <span>{verdict}</span>}
        <span className={verdict && !roomy ? 'sr-only' : undefined}>
          {verdict && ', '}
          <span>{source}</span>
        </span>
      </span>
      {detail && <span className="-ml-1 shrink-0 whitespace-pre">{`, ${detail}`}</span>}
    </p>
  )
}

/** The room a duration needs to be there, or it would go as it got longer. */
const LONGEST_HELD = ' for 14 min 59 s'

function StateLine({
  worst,
  named,
  at,
  density,
  timed,
}: {
  worst: Excursion
  named: boolean
  at: number | undefined
  density: Density
  timed: boolean
}) {
  const { since } = worst.state
  const held =
    timed && since !== null && at !== undefined ? ` for ${formatHeld(at - since)}` : ''
  const sentence = excursionSentence(worst, named)
  return (
    <p
      title={sentence + held}
      className={cn(
        density === 'small' ? 'sr-only' : 'flex min-w-0 items-center gap-[5px]',
        SUBTITLE_SIZE(density),
      )}
      style={density === 'small' ? undefined : { lineHeight: `${FRAME[density].subtitle}px` }}
    >
      {density !== 'small' && <StateIcon level={worst.state.level} />}
      {/* What does not fit wraps out of sight as a whole: how long, and then
          above what. */}
      <span
        className="flex flex-1 flex-wrap overflow-hidden whitespace-pre tabular-nums"
        style={{ height: FRAME[density].subtitle }}
      >
        {sentence.split(/(?=, )/).map((part) => (
          <span key={part}>{part}</span>
        ))}
        {held && (
          <span style={{ minWidth: textWidth(LONGEST_HELD, false, subtitlePx(density)) }}>{held}</span>
        )}
      </span>
    </p>
  )
}

function HeaderValue({
  reading,
  size,
  unitless,
  outside,
  critical,
}: {
  reading: SeriesReading
  size: number
  unitless?: boolean
  outside: readonly Excursion[]
  critical: boolean
}) {
  const level = outside.find((entry) => entry.reading.id === reading.id)?.state.level ?? null
  const plated = level !== null && !critical
  return (
    // The room of its longest value, so the title beside it does not move with
    // the digits. Its plate reaches out of that on both sides, so neither do they.
    <div
      className="relative ml-auto flex shrink-0 justify-end"
      style={{
        width: `min(100%, ${reservedWidth(reading, size, unitless ? 0 : undefined)}px)`,
        left: plated ? PLATE_PX / 2 : undefined,
      }}
    >
      <Value
        reading={reading}
        size={size}
        unitless={unitless}
        level={critical ? null : level}
        inherit={critical}
      />
    </div>
  )
}

/** The same values where they do not fit side by side: a row each. */
function HeaderRows({
  readings,
  keys,
  width,
}: {
  readings: readonly SeriesReading[]
  keys: 'line' | 'part'
  width: number
}) {
  const paintOf = usePaint()
  // Rows are only picked where a size fits.
  const px = rowFigurePx(readings, width) ?? EACH_MIN_PX
  return (
    <dl>
      {readings.map((reading) => (
        <div
          key={reading.id}
          className="flex items-center justify-between whitespace-nowrap"
          style={{ height: FIGURE_ROW_PX }}
        >
          <dt className="flex items-center gap-1.5 text-xs text-ink-2">
            <SeriesKey color={paintOf(reading.color).color} kind={keys} />
            {reading.label}
          </dt>
          <dd>
            <Value
              reading={reading}
              size={px}
              unitWidth={textWidth(longestText(reading).unit)}
            />
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** One value per line of the plot, or per part of a stack, under its mark and
 *  its name. */
function HeaderValues({
  readings,
  density,
  keys,
  room,
  titles,
}: {
  readings: readonly SeriesReading[]
  density: Density
  keys: 'line' | 'part'
  /** The width they share, in px, with the titles beside them where they stand
   *  there. Nothing or less is unmeasured. */
  room: number
  titles: number
}) {
  const lost = useConnectionLost()
  const paintOf = usePaint()
  const small = density === 'small'
  const step = eachFigurePx(density)
  const widths = (px: number) => eachWidths(readings, px, small)
  const wide = (px: number) =>
    widths(px).reduce((sum, width) => sum + width, FIGURES_GAP_PX * (readings.length - 1))
  const largest = (least: number, room: number) => {
    for (let px = step; px >= least; px -= 2) if (wide(px) <= room) return px
    return null
  }
  const px =
    small || room <= 0
      ? step
      : (largest(EACH_SOURCED_PX, room - titles) ??
        largest(EACH_MIN_PX, room - Math.min(titles, TITLE_MIN_PX)) ??
        EACH_MIN_PX)
  const reserved = widths(px)
  return (
    <dl
      className={cn('flex', small && 'items-center')}
      style={{ gap: FIGURES_GAP_PX, width: wide(px), height: small ? SMALL_FIGURES_PX : undefined }}
    >
      {readings.map((reading, i) => {
        const { value, unit } = readingText(reading)
        return (
          <div
            key={reading.id}
            className={cn('min-w-0', small && 'flex items-center gap-1.5')}
            // The room of its longest value, so the one after it stays put.
            style={{ flex: `0 1 ${reserved[i]}px`, height: small ? SMALL_FIGURES_PX : undefined }}
          >
            <dt
              className={cn(
                'flex items-center gap-1.5 truncate text-xs text-ink-2',
                // On the line of the figure, whether there is one or words.
                small && 'relative top-px shrink-0',
              )}
            >
              <SeriesKey color={paintOf(reading.color).color} kind={keys} />
              {reading.label}
            </dt>
            <dd
              className="flex items-baseline gap-1 whitespace-nowrap"
              // The step's own height, which the body below was measured against.
              style={{ minHeight: step, lineHeight: `${step}px` }}
            >
              {reading.now.state !== 'value' ? (
                <Words>{value}</Words>
              ) : (
                <>
                  <b
                    className={cn(lost && 'font-normal text-ink-2')}
                    style={{ fontSize: px }}
                  >
                    {value}
                  </b>
                  {unit && saysUnit(readings, i) && (
                    <span className="text-xs text-ink-2">{unit}</span>
                  )}
                </>
              )}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

/** The mark a series is drawn with. On the red of a critical header it has an
 *  edge, or a series near that red would have none. */
export function SeriesKey({
  color,
  kind,
  className,
}: {
  color: Hex
  kind: 'line' | 'part'
  className?: string
}) {
  const height = kind === 'part' ? 8 : 3
  return (
    <svg
      width={SERIES_KEY_PX}
      height="8"
      aria-hidden="true"
      className={cn('shrink-0 overflow-visible', className)}
    >
      <rect
        y={(8 - height) / 2}
        width={SERIES_KEY_PX}
        height={height}
        fill={color}
        className="[[data-critical]_&]:stroke-on-crit"
        strokeWidth={2}
        paintOrder="stroke"
      />
    </svg>
  )
}
