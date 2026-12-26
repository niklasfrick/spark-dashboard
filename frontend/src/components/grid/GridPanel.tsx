import { Settings2, X } from 'lucide-react'
import { useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { ANCHORED_POPOVER, useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { isKnownPanelType } from '@/lib/dashboard/panels'
import { panelTitle, type DashboardPanel } from '@/lib/dashboard/schema'
import { PanelDeviceContext } from './panelDevice'
import { PanelSettings, type PanelEdits } from './PanelSettings'
import { renderPanelContent } from './panelRegistry'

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
 * Escape or a pointer anywhere else, which includes the start of a drag.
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
   *  and the X. Absent, the frame offers neither. */
  edits?: PanelEdits
}) {
  const title = panelTitle(panel)
  // Reported up by the content, which is the only thing that knows what its
  // binding resolved to — see `panelDevice`.
  const [device, setDevice] = useState<string | null>(null)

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
  useAnchoredPosition(configuring, gearRef, popoverRef)

  /** Done: the operator goes on from the gear they opened the settings with. */
  const close = () => {
    setOpen(false)
    gearRef.current?.focus()
  }

  return (
    <section
      aria-label={title}
      className={`h-full min-h-0 flex flex-col rounded-md border bg-[#151519] px-2 py-1.5 overflow-hidden ${
        editing ? 'select-none' : ''
      } ${movable ? 'cursor-move' : ''} ${editing ? (configuring ? 'border-[#76B900]' : 'border-[#76B900]/40') : 'border-white/[0.04]'}`}
    >
      <div className="shrink-0 flex items-center gap-1">
        <h3 className="shrink-0 text-[11px] font-semibold text-zinc-200 truncate">{title}</h3>
        {/* The hardware, beside the name of the metric — the title never gives
            up room for it, and it truncates away to nothing on a panel too
            narrow to hold both. The separator sits inside the span so the two
            disappear together rather than leaving a stray dot. */}
        {device && (
          <span
            className="flex-1 min-w-0 truncate text-[10px] text-zinc-500"
            title={device}
          >
            <span className="text-zinc-600">·</span> {device}
          </span>
        )}
        {editing && edits && (
          // Inline rather than Tailwind: the hit areas are what the browser
          // test measures, and that project runs no Tailwind build.
          <span style={FRAME_CONTROLS}>
            <button
              ref={gearRef}
              type="button"
              aria-label={`Configure ${title}`}
              aria-haspopup="dialog"
              aria-expanded={configuring}
              onClick={toggle}
              style={FRAME_BUTTON}
              className={`rounded transition-colors ${
                configuring ? 'text-[#76B900]' : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              <Settings2 aria-hidden="true" className="w-3 h-3" />
            </button>
            <button
              type="button"
              aria-label={`Remove ${title}`}
              onClick={edits.onRemove}
              style={FRAME_BUTTON}
              className="rounded text-red-500 hover:text-red-400 transition-colors"
            >
              <X aria-hidden="true" className="w-3 h-3" />
            </button>
          </span>
        )}
      </div>
      <div className={`flex-1 min-h-0 min-w-0 ${editing ? 'pointer-events-none' : ''}`}>
        <PanelDeviceContext.Provider value={setDevice}>
          {renderPanelContent(panel) ?? <PanelPlaceholder type={panel.type} />}
        </PanelDeviceContext.Provider>
      </div>

      {configuring &&
        edits &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={`${title} settings`}
            onKeyDown={(event) => {
              if (event.key === 'Escape') gearRef.current?.focus()
            }}
            // Inline: the placement is computed from this box, so its width
            // must hold anywhere the dialog renders — including the browser
            // test project, which runs no Tailwind build.
            style={{ ...ANCHORED_POPOVER, width: '16rem' }}
            className="z-50 rounded-md border border-[#76B900]/30 bg-[#0d0d10]/95 backdrop-blur-sm shadow-xl p-3 text-[11px] text-zinc-200"
          >
            <PanelSettings panel={panel} {...edits} onClose={close} />
          </div>,
          document.body,
        )}
    </section>
  )
}

/** The gear and the X, apart enough that aiming at one does not hit the other. */
const FRAME_CONTROLS: CSSProperties = {
  display: 'flex',
  gap: 8,
  marginLeft: 'auto',
  flexShrink: 0,
}

/**
 * A 24 px target around a 12 px icon. The negative margin keeps the header as
 * tall as the title, so entering edit mode does not shrink what the panel draws.
 */
const FRAME_BUTTON: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 24,
  height: 24,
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
    <div className="h-full flex items-center justify-center text-center">
      <p className="text-xs text-zinc-500">
        {isKnownPanelType(type)
          ? 'This panel is not available yet.'
          : `This version of the dashboard cannot render a “${type}” panel.`}
      </p>
    </div>
  )
}
