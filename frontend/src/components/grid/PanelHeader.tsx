import { TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { StateIcon } from '@/components/ui/StateIcon'
import { useConnectionLost } from '@/hooks/useConnectionLost'
import type { ElementSize } from '@/hooks/useElementSize'
import { excursionSentence, formatHeld, type Excursion } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { cn } from '@/lib/utils'
import { readingText, reservedDigits, reservedWidth } from './forms/figure'
import { NotReported, Value } from './forms/Value'
import type { PanelHeader as Header } from './panelFrame'
import {
  EACH_MIN_PX,
  FIGURES_BESIDE_PX,
  FIGURES_GAP_PX,
  FRAME,
  HEADER_GAP_PX,
  SMALL_FIGURES_PX,
  besideFigure,
  controlsWidth,
  eachFigurePx,
  eachWidths,
  headerFigure,
  panelDensity,
  saysUnit,
  type Density,
} from './panels/mode'

/** Room a title keeps beside several figures, which shrink to leave it. */
const TITLE_MIN_PX = 190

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
  const one = figures === 'one' && readings.length > 0 ? headerFigure(title, readings[0], size) : null
  // Edit mode has less room beside the title, and nothing may move for it. The
  // value shrinks into what there is, or waits until the buttons are gone.
  const px =
    one && !one.under && controls
      ? besideFigure(title, readings[0], size, EDITED_MIN_PX, frameButtons)
      : one?.px
  const beside = one
    ? !one.under
    : small || size.width >= FIGURES_BESIDE_PX || size.width === 0
  const values =
    one ? (
      px && (
        <HeaderValue reading={readings[0]} size={px} outside={outside} critical={critical} />
      )
    ) : figures === 'each' && readings.length > 0 ? (
      <HeaderValues
        readings={readings}
        density={density}
        keys={keys}
        room={size.width - 2 * frame.padX - (beside ? TITLE_MIN_PX + frameButtons : 0)}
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
        <div className={cn('min-w-0 flex-1', small && 'flex items-center gap-[5px]')}>
          {small && worst && <StateIcon level={worst.state.level} />}
          <h3
            className="truncate"
            style={{ lineHeight: `${frame.title}px`, fontSize: frame.titlePx }}
          >
            {title}
          </h3>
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
      title={sourceTitle}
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
      {/* One line that truncates as a whole, with the source on its own in it
          to be found by. */}
      <span className="truncate">
        {verdict && <span>{verdict}</span>}
        <span className={verdict && !roomy ? 'sr-only' : undefined}>
          {verdict && ', '}
          <span>{source}</span>
          {detail && <span>, {detail}</span>}
        </span>
      </span>
    </p>
  )
}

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
  return (
    <p
      className={cn(
        density === 'small' ? 'sr-only' : 'flex min-w-0 items-center gap-[5px]',
        SUBTITLE_SIZE(density),
      )}
      style={density === 'small' ? undefined : { lineHeight: `${FRAME[density].subtitle}px` }}
    >
      {density !== 'small' && <StateIcon level={worst.state.level} />}
      <span className="truncate tabular-nums">
        {excursionSentence(worst, named)}
        {held}
      </span>
    </p>
  )
}

function HeaderValue({
  reading,
  size,
  outside,
  critical,
}: {
  reading: SeriesReading
  size: number
  outside: readonly Excursion[]
  critical: boolean
}) {
  const level = outside.find((entry) => entry.reading.id === reading.id)?.state.level ?? null
  return (
    // The room of the longest value the scale has, so the title beside it does
    // not move with the digits.
    <div className="flex shrink-0 justify-end" style={{ minWidth: `min(100%, ${reservedWidth(reading, size)}px)` }}>
      <Value reading={reading} size={size} level={critical ? null : level} inherit={critical} />
    </div>
  )
}

/** One value per line of the plot, or per part of a stack, under its mark and
 *  its name. */
function HeaderValues({
  readings,
  density,
  keys,
  room,
}: {
  readings: readonly SeriesReading[]
  density: Density
  keys: 'line' | 'part'
  /** The width they share, in px. Nothing or less is unmeasured. */
  room: number
}) {
  const lost = useConnectionLost()
  const small = density === 'small'
  const step = eachFigurePx(density)
  const widths = (px: number) => eachWidths(readings, px)
  const wide = (px: number) =>
    widths(px).reduce((sum, width) => sum + width, FIGURES_GAP_PX * (readings.length - 1))
  let px = step
  while (!small && room > 0 && px > EACH_MIN_PX && wide(px) > room) px -= 2
  const reserved = widths(px)
  return (
    <dl
      className={cn('flex', small && 'items-center gap-3')}
      style={small ? { height: SMALL_FIGURES_PX } : { gap: FIGURES_GAP_PX, width: wide(px) }}
    >
      {readings.map((reading, i) => {
        const { value, unit } = readingText(reading)
        return (
          <div
            key={reading.id}
            className={cn('min-w-0', small && 'flex items-baseline gap-1.5')}
            // The room of its longest value, so the one after it stays put.
            style={small ? undefined : { flex: `0 1 ${reserved[i]}px` }}
          >
            <dt className="flex items-center gap-1.5 truncate text-xs text-ink-2">
              <SeriesKey index={i} kind={keys} />
              {reading.label}
            </dt>
            <dd
              className="flex items-baseline gap-1 whitespace-nowrap"
              // The step's own height, which the body below was measured against.
              style={{ minHeight: step, lineHeight: `${step}px` }}
            >
              {reading.now.state === 'not-reported' ? (
                <NotReported />
              ) : (
                <>
                  <b
                    className={cn(lost && 'font-normal text-ink-2')}
                    style={{ fontSize: px, minWidth: small ? `${reservedDigits(reading)}ch` : undefined }}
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

/** The mark a series is drawn with. */
export function SeriesKey({ index, kind }: { index: number; kind: 'line' | 'part' }) {
  const step = Math.min(index, 2)
  return (
    <svg width="14" height="8" aria-hidden="true" className="shrink-0">
      {kind === 'part' ? (
        <rect width="14" height="8" style={{ fill: `var(--part-${step + 1})` }} />
      ) : (
        <path
          d="M1 4h12"
          strokeLinecap="round"
          strokeWidth={step === 0 ? 2.25 : 1.75}
          style={{ stroke: step === 0 ? 'var(--ink)' : `var(--series-${step + 1})` }}
        />
      )}
    </svg>
  )
}
