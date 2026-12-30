import { Plus } from 'lucide-react'
import { useId } from 'react'
import { Button, MENU_ROW } from '@/components/ui/controls'
import { Popover } from '@/components/ui/Popover'
import { useSite } from '@/hooks/useSite'
import {
  defaultPanelTitle,
  needsEndpoint,
  panelTypesByGroup,
  type PanelType,
} from '@/lib/dashboard/panels'

/**
 * Every panel type this dashboard can show, as a list to add from.
 *
 * This is where the full vocabulary becomes reachable rather than only
 * preset-placed. It leaves out only what its feed can never fill
 * (`needsEndpoint`) and lists the rest whatever the host reports, which is only
 * safe because the registry covers the whole of it — a type offered here and
 * rendered as an empty box is the bug #110 was; `panelRegistry.test` is what
 * holds the two together.
 *
 * **Click-to-add, not drag-from-palette.** The chosen panel is placed in the
 * first free slot and dragged into position from there, so nothing has to be
 * aimed at empty space; dragging out of a list is more moving parts and
 * notably worse on touch. The list closes on the way out for the same reason:
 * the operator's next move is on the panel that just landed, and a list over
 * the page is in the way of it.
 */
export function PanelPalette({
  onAdd,
  initiallyOpen = false,
}: {
  onAdd: (type: PanelType) => void
  /** Open on mount, for a session begun to add panels rather than to arrange them. */
  initiallyOpen?: boolean
}) {
  const headingPrefix = useId()
  const { namesEndpoints } = useSite()

  return (
    <Popover
      label="Panel palette"
      width={552}
      menu
      initiallyOpen={initiallyOpen}
      trigger={(props) => (
        <Button {...props}>
          <Plus aria-hidden />
          Add panel
        </Button>
      )}
    >
      {(close) => (
        // Groups come from the registry, in its order, so a type sits under the
        // heading it declares and related panels stay together.
        <div className="grid grid-cols-3 gap-1 phone:grid-cols-1">
          {panelTypesByGroup().map(({ id, label, types }) => (
          <div key={id} role="group" aria-labelledby={`${headingPrefix}-${id}`}>
            <h3 id={`${headingPrefix}-${id}`} className="px-2 pt-2 pb-1 text-xs text-ink-2">
              {label}
            </h3>
            {types.filter((type) => namesEndpoints || !needsEndpoint(type)).map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => {
                  close()
                  onAdd(type)
                }}
                className={MENU_ROW}
              >
                {defaultPanelTitle(type)}
              </button>
            ))}
          </div>
          ))}
        </div>
      )}
    </Popover>
  )
}
