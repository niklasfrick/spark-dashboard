import { ArrowDown, ArrowUp, Settings2, Trash2 } from 'lucide-react'
import {
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { ANCHORED_POPOVER, useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { POPOVER } from '@/components/ui/Popover'
import { useElementSize } from '@/hooks/useElementSize'
import { useFaces } from '@/hooks/useFaces'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { isKnownPanelType } from '@/lib/dashboard/panels'
import { panelTitle, type DashboardPanel } from '@/lib/dashboard/schema'
import { placeBeside } from '@/lib/popoverPlacement'
import { cn } from '@/lib/utils'
import { PHONE } from './breakpoint'
import { PanelFrameContext, type PanelHeader as Header } from './panelFrame'
import { PanelHeader } from './PanelHeader'
import { PanelSettings, type PanelEdits } from './PanelSettings'
import { renderPanelContent } from './panelRegistry'
import { PanelNotice } from './panels/PanelNotice'
import {
  CONTROLS_GAP_PX,
  CONTROL_PX,
  FRAME,
  THUMB_PX,
  hasBin,
  hasThumbBin,
  panelDensity,
  thumbControlsWidth,
  type Density,
} from './panels/mode'

/** Where a panel stands in the stacked column while it is being edited, counted
 *  from zero, and the way to another place. */
export interface ColumnTurn {
  at: number
  of: number
  onStep: (to: number) => void
}

/**
 * One panel on the grid: the product's card chrome around whatever the type's
 * registered component renders. When nothing is registered the frame stays and
 * a placeholder says why — a panel must keep its slot rather than break the
 * page or silently vanish, because the layout around it is something the
 * operator authored.
 *
 * In edit mode its contents stop taking the pointer — a drag would start either
 * way, since the grid listens on the frame and the event bubbles, but a chart
 * that pops a tooltip under a panel in flight is noise the operator did not ask
 * for. The header keeps its pointer, because that is where the panel's own
 * settings and removal live; the grid library declines to start a drag on a
 * button, so the two do not fight.
 *
 * In the stacked column on a phone the header is also what the panel is dragged
 * by (`column.ts`), and it has two more buttons, which move the panel one place
 * up or down. All of its buttons are as large as a thumb needs there.
 *
 * The gear opens the panel's settings in a dialog beside it, rendered into the
 * body and placed against the viewport like every popover here: the panel, its
 * frame and the grid all clip, and a row above the grid would take height from
 * the grid and resize every panel on the page. Like any popover it closes on
 * Escape or a pointer anywhere else, which includes the start of a drag. A
 * double click anywhere on the panel opens them too, for a hand that is already
 * on it.
 */
export function GridPanel({
  panel,
  editing = false,
  movable = false,
  turn,
  edits,
}: {
  panel: DashboardPanel
  editing?: boolean
  /** The grid will drag and resize this panel. */
  movable?: boolean
  /** The panel is in the stacked column, where it can be moved up and down. */
  turn?: ColumnTurn
  /** What the operator can change from the frame: the settings the gear opens,
   *  and the removal. Absent, the frame offers neither. */
  edits?: PanelEdits
}) {
  const title = panelTitle(panel)
  const [frameRef, size] = useElementSize<HTMLElement>()
  const density = panelDensity(size)
  const frame = FRAME[density]
  // Reported up by the content, which is the only thing that knows what its
  // binding resolved to, and read against the size reported down: `panelFrame`.
  const [header, report] = useState<Header | null>(null)
  const channel = useMemo(() => ({ size, report }), [size])
  const faces = useFaces()
  // Kept, because a new header renders this frame and the content is what
  // reported it: rendering that again would report again, without end.
  const content = useMemo(() => {
    void faces // a file of the face came; all text has another width
    return renderPanelContent(panel) ?? <PanelPlaceholder type={panel.type} />
  }, [panel, faces])

  const {
    open: configuring,
    setOpen,
    toggle,
    containerRef: gearRef,
    popoverRef,
  } = useDismissablePopover<HTMLButtonElement>()
  // The settings belong to the edit session. One ended from the keyboard, with
  // no pointer going down outside them, must not bring them back with the next.
  if (configuring && !editing) setOpen(false)
  useAnchoredPosition(configuring, frameRef, popoverRef, placeBeside)

  // On a phone the settings are below the panel, which makes room for them.
  const phone = useMediaQuery(PHONE)
  useEffect(() => {
    if (configuring && phone) frameRef.current?.scrollIntoView({ block: 'start' })
  }, [configuring, phone, frameRef])

  const openOnDoubleClick = (event: MouseEvent) => {
    if (!(event.target as Element).closest('button')) setOpen(true)
  }

  /** Done: the operator goes on from the gear they opened the settings with. */
  const close = () => {
    setOpen(false)
    gearRef.current?.focus()
  }

  return (
    <section
      ref={frameRef}
      aria-label={title}
      onDoubleClick={editing && edits ? openOnDoubleClick : undefined}
      // Inline: the box decides what a panel shows, so it must hold in the
      // browser test project too, which runs no Tailwind build.
      style={{ height: '100%' }}
      className={cn(
        'min-h-0 overflow-hidden rounded-sm bg-panel focus:outline-2 focus:-outline-offset-2',
        // Inside the box, which the grid cell around it clips.
        editing && 'select-none outline -outline-offset-1 outline-edge',
        configuring && 'outline-2 -outline-offset-2 outline-ink',
        movable && 'cursor-grab active:cursor-grabbing',
      )}
    >
      <div
        className="flex flex-col"
        style={{ height: '100%', padding: `${frame.padY}px ${frame.padX}px`, boxSizing: 'border-box' }}
      >
        <PanelHeader
          title={title}
          header={header}
          size={size}
          controlsPx={turn && thumbControlsWidth(size)}
          controls={
            editing &&
            edits && (
              <span style={turn ? thumbControls(density) : FRAME_CONTROLS}>
                {turn && (
                  <>
                    <StepButton title={title} direction="up" turn={turn} density={density} />
                    <StepButton title={title} direction="down" turn={turn} density={density} />
                  </>
                )}
                <FrameButton
                  ref={gearRef}
                  thumb={turn && density}
                  aria-label={`Configure ${title}`}
                  title="Chart type and settings"
                  aria-haspopup="dialog"
                  aria-expanded={configuring}
                  onClick={toggle}
                >
                  <Settings2 aria-hidden="true" />
                </FrameButton>
                {(turn ? hasThumbBin(size) : hasBin(size)) && (
                  <FrameButton
                    thumb={turn && density}
                    aria-label={`Remove ${title}`}
                    title="Remove panel"
                    onClick={edits.onRemove}
                  >
                    <Trash2 aria-hidden="true" />
                  </FrameButton>
                )}
              </span>
            )
          }
        />
        <div
          className={cn('min-h-0 min-w-0 flex-1', editing && 'pointer-events-none')}
          style={{ flex: '1 1 0', minHeight: 0 }}
        >
          <PanelFrameContext.Provider value={channel}>{content}</PanelFrameContext.Provider>
        </div>
      </div>

      {configuring &&
        edits &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            tabIndex={-1}
            aria-label={`${title} settings`}
            onKeyDown={(event) => {
              if (event.key === 'Escape') gearRef.current?.focus()
            }}
            style={{ ...ANCHORED_POPOVER, width: phone ? 'calc(100vw - 16px)' : 344 }}
            // The last row stays over the end of what scrolls: `PanelSettings`.
            className={cn(POPOVER, 'p-3.5 phone:scroll-pb-20')}
          >
            <PanelSettings panel={panel} drawn={header} {...edits} onClose={close} />
          </div>,
          document.body,
        )}
    </section>
  )
}

const FRAME_CONTROLS: CSSProperties = {
  display: 'flex',
  gap: CONTROLS_GAP_PX,
  marginLeft: 'auto',
  flexShrink: 0,
}

/** The row in the panel's top right corner. Over its padding, and with no height
 *  of its own, for the same reason as `FRAME_BUTTON`. */
const thumbControls = (density: Density): CSSProperties => {
  const { padX, padY } = FRAME[density]
  return {
    display: 'flex',
    flexShrink: 0,
    height: THUMB_PX,
    margin: `-${padY}px -${padX}px -${THUMB_PX - padY}px auto`,
  }
}

const FLEX_CENTER: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
}

/**
 * A 24 px target around a 16 px icon. The negative margin keeps the header as
 * tall as the title, so entering edit mode does not shrink what the panel draws.
 */
const FRAME_BUTTON: CSSProperties = {
  ...FLEX_CENTER,
  width: CONTROL_PX,
  height: CONTROL_PX,
  margin: '-4px 0',
}

/** What is seen of a thumb's target when it is pressed. */
const THUMB_GROUND_PX = 30

/**
 * One of the frame's own buttons. Its size is inline rather than Tailwind: the
 * hit area is what the browser test measures, and most of that project runs no
 * Tailwind build.
 */
function FrameButton({
  thumb,
  children,
  ...props
}: ComponentProps<'button'> & {
  /** On a phone the target is larger than what is seen of it, which stands
   *  beside the titles. */
  thumb?: Density
}) {
  if (!thumb) {
    return (
      <button
        type="button"
        {...props}
        style={FRAME_BUTTON}
        className="rounded-sm transition-colors hover:bg-hover active:bg-press"
      >
        {children}
      </button>
    )
  }
  const { padY, title, subtitle } = FRAME[thumb]
  const off = props['aria-disabled'] === true
  return (
    <button
      type="button"
      {...props}
      className={cn('group rounded-sm', off && 'cursor-not-allowed')}
      style={{ ...FLEX_CENTER, alignItems: 'start', width: THUMB_PX, height: THUMB_PX }}
    >
      <span
        className={cn(
          'rounded-sm transition-colors',
          off ? 'opacity-45' : 'group-hover:bg-hover group-active:bg-press',
        )}
        style={{
          ...FLEX_CENTER,
          width: THUMB_GROUND_PX,
          height: THUMB_GROUND_PX,
          marginTop: padY + (title + subtitle - THUMB_GROUND_PX) / 2,
        }}
      >
        {children}
      </span>
    </button>
  )
}

/** Moves the panel one place. At the end of the column it is marked unavailable
 *  rather than `disabled`, so it keeps the focus of whoever walked it there. */
function StepButton({
  title,
  direction,
  turn,
  density,
}: {
  title: string
  direction: 'up' | 'down'
  turn: ColumnTurn
  density: Density
}) {
  const to = turn.at + (direction === 'up' ? -1 : 1)
  const off = to < 0 || to >= turn.of
  const Icon = direction === 'up' ? ArrowUp : ArrowDown
  return (
    <FrameButton
      thumb={density}
      aria-label={`Move ${title} ${direction}`}
      title={`Move ${direction}`}
      aria-disabled={off}
      onClick={() => {
        if (!off) turn.onStep(to)
      }}
    >
      <Icon aria-hidden="true" />
    </FrameButton>
  )
}

/**
 * The two ways a panel can have no content, told apart because the operator's
 * next move differs: an unknown type means this build was rolled back past the
 * one that created the panel, while a known type without a component is simply
 * not built yet and needs no action at all.
 */
function PanelPlaceholder({ type }: { type: string }) {
  return (
    <PanelNotice state="Not available">
      {isKnownPanelType(type)
        ? 'This panel is not available yet.'
        : `This version of the dashboard cannot render a “${type}” panel.`}
    </PanelNotice>
  )
}
