import { Settings2, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent } from 'react'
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
import { CONTROLS_GAP_PX, CONTROL_PX, FRAME, hasBin, panelDensity } from './panels/mode'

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
 * for. The frame says it is draggable only where it is: the stacked column on a
 * phone is edited too, but nothing on it moves. The header keeps its pointer,
 * because that is where the panel's own settings and removal live; the grid
 * library declines to start a drag on a button, so the two do not fight.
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
  edits,
}: {
  panel: DashboardPanel
  editing?: boolean
  /** The grid will drag and resize this panel. */
  movable?: boolean
  /** What the operator can change from the frame: the settings the gear opens,
   *  and the removal. Absent, the frame offers neither. */
  edits?: PanelEdits
}) {
  const title = panelTitle(panel)
  const [frameRef, size] = useElementSize<HTMLElement>()
  const frame = FRAME[panelDensity(size)]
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
          controls={
            editing &&
            edits && (
              // Inline rather than Tailwind: the hit areas are what the browser
              // test measures, and that project runs no Tailwind build.
              <span style={FRAME_CONTROLS}>
                <button
                  ref={gearRef}
                  type="button"
                  aria-label={`Configure ${title}`}
                  title="Chart type and settings"
                  aria-haspopup="dialog"
                  aria-expanded={configuring}
                  onClick={toggle}
                  style={FRAME_BUTTON}
                  className="rounded-sm transition-colors hover:bg-hover active:bg-press"
                >
                  <Settings2 aria-hidden="true" />
                </button>
                {hasBin(size) && (
                  <button
                    type="button"
                    aria-label={`Remove ${title}`}
                    title="Remove panel"
                    onClick={edits.onRemove}
                    style={FRAME_BUTTON}
                    className="rounded-sm transition-colors hover:bg-hover active:bg-press"
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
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
            className={cn(POPOVER, 'p-3.5')}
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

/**
 * A 24 px target around a 16 px icon. The negative margin keeps the header as
 * tall as the title, so entering edit mode does not shrink what the panel draws.
 */
const FRAME_BUTTON: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: CONTROL_PX,
  height: CONTROL_PX,
  margin: '-4px 0',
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
