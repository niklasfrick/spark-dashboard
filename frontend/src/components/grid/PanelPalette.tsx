import { useId } from 'react'
import {
  ANCHORED_POPOVER,
  POPOVER_MAX_HEIGHT,
  useAnchoredPosition,
} from '@/hooks/useAnchoredPosition'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { defaultPanelTitle, panelTypesByGroup, type PanelType } from '@/lib/dashboard/panels'
import { BarButton } from './BarButton'

/**
 * Every panel type the dashboard can show, as a list to add from.
 *
 * This is where the full vocabulary becomes reachable rather than only
 * preset-placed. It lists the whole of it unconditionally, which is only safe
 * because the registry covers the whole of it — a type offered here and
 * rendered as an empty box is the bug #110 was; `panelRegistry.test` is what
 * holds the two together.
 *
 * **Click-to-add, not drag-from-palette.** The chosen panel is placed in the
 * first free slot and dragged into position from there, so nothing has to be
 * aimed at empty space; dragging out of a list is more moving parts and
 * notably worse on touch. The list closes on the way out for the same reason:
 * the operator's next move is on the panel that just landed, and a list over
 * the page is in the way of it.
 *
 * It is placed against the viewport rather than below its button by CSS: on a
 * phone the button sits mid-row, and a list hung from its right edge would
 * open off the left of the screen.
 */
export function PanelPalette({
  onAdd,
  initiallyOpen = false,
}: {
  onAdd: (type: PanelType) => void
  /** Open on mount, for a session begun to add panels rather than to arrange them. */
  initiallyOpen?: boolean
}) {
  const { open, setOpen, toggle, containerRef, popoverRef } = useDismissablePopover<
    HTMLDivElement,
    HTMLElement
  >(initiallyOpen)
  useAnchoredPosition(open, containerRef, popoverRef)
  const headingPrefix = useId()

  return (
    <div ref={containerRef}>
      <BarButton expanded={open} onClick={toggle}>
        Add panel
      </BarButton>

      {open && (
        <section
          ref={popoverRef}
          aria-label="Panel palette"
          // Inline: the placement is computed from this box, and whether it
          // fits a phone, over the panels, is measured in the browser test
          // project, which runs no Tailwind build.
          style={{
            ...ANCHORED_POPOVER,
            zIndex: 20,
            width: '14rem',
            maxHeight: `min(60vh, ${POPOVER_MAX_HEIGHT})`,
          }}
          className="rounded-md border border-white/[0.08] bg-[#0d0d10] p-1 shadow-xl"
        >
          {/* Groups come from the registry, in its order, so a type sits
              under the heading it declares and related panels stay together. */}
          {panelTypesByGroup().map(({ id, label, types }) => (
            <div key={id} role="group" aria-labelledby={`${headingPrefix}-${id}`}>
              <h3
                id={`${headingPrefix}-${id}`}
                className="px-2 pt-2 pb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500"
              >
                {label}
              </h3>
              {types.map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    setOpen(false)
                    onAdd(type)
                  }}
                  className="w-full text-left px-2 py-1.5 rounded text-xs text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-100 transition-colors"
                >
                  {defaultPanelTitle(type)}
                </button>
              ))}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
