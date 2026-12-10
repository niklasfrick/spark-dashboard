import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { STARTING_LAYOUTS, type StartingLayout } from '@/lib/dashboard/startingLayouts'

interface PagesMenuProps {
  /** Nothing can be written on this instance; the standing banner says why. */
  readOnly: boolean
  /** A layout edit is open, so the page list must hold still until it is settled. */
  locked: boolean
  /** A page write is in flight; a second one would race it. */
  busy: boolean
  /** Makes a page, empty or from the starting layout given. Resolves to whether it was stored. */
  onCreate: (layout?: StartingLayout) => Promise<boolean>
}

/**
 * Where a page is made.
 *
 * A page is **written when it is made**, unlike a layout change. A drag is one
 * of hundreds of intermediate positions and needs a session to hold it;
 * "create a page" is already the deliberate, named request that a save button
 * would only ask the operator to repeat.
 *
 * New page is a choice, not a single button: one of the starting layouts, or
 * an empty page. Both are one click, because neither is the other's advanced
 * option. An operator building a page for their workload wants the empty one,
 * and one who wants the old dashboard back wants Standard.
 *
 * The new page opens named after its position or its layout, and is renamed
 * from its Page config.
 */
export function PagesMenu({ readOnly, locked, busy, onCreate }: PagesMenuProps) {
  const { open, setOpen, toggle, containerRef } = useDismissablePopover<HTMLDivElement>()

  const create = async (layout?: StartingLayout) => {
    if (await onCreate(layout)) setOpen(false)
  }

  const disabled = readOnly || locked || busy
  const reason = readOnly
    ? 'This dashboard is read-only, so pages cannot be added.'
    : locked
      ? 'Save or discard your layout changes to add a page.'
      : null

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="text-[10px] uppercase tracking-wider px-2 py-1 rounded border border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors"
      >
        New page
      </button>

      {open && (
        <section
          aria-label="New page"
          className="absolute right-0 top-full z-20 mt-1 w-64 rounded-md border border-white/[0.08] bg-[#0d0d10] p-2 shadow-xl flex flex-col gap-2"
        >
          {reason && <p className="text-[11px] text-amber-300/90 leading-snug">{reason}</p>}

          <div className="flex gap-1.5">
            {STARTING_LAYOUTS.map((layout) => (
              <MenuButton key={layout.name} disabled={disabled} onClick={() => void create(layout)}>
                {layout.name} layout
              </MenuButton>
            ))}
            <MenuButton disabled={disabled} onClick={() => void create()}>
              Empty page
            </MenuButton>
          </div>
        </section>
      )}
    </div>
  )
}

function MenuButton({
  children,
  disabled,
  onClick,
}: {
  children: React.ReactNode
  disabled: boolean
  onClick: () => void
}) {
  return (
    <div className="flex-1">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={`w-full text-left px-2 py-1.5 rounded text-[11px] border transition-colors ${
          disabled
            ? 'border-white/[0.04] text-zinc-600 cursor-not-allowed'
            : 'border-white/[0.08] text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-100'
        }`}
      >
        {children}
      </button>
    </div>
  )
}
