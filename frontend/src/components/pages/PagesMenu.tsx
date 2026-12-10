import { useState } from 'react'
import { ConfirmAction } from '@/components/ui/ConfirmAction'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { STARTING_LAYOUTS, type StartingLayout } from '@/lib/dashboard/startingLayouts'

interface PagesMenuProps {
  /** The page being viewed — the one this menu renames and deletes. */
  page: DashboardPage
  /** False for the only page there is: deleting it would leave nothing to show. */
  canDelete: boolean
  /** Nothing can be written on this instance; the standing banner says why. */
  readOnly: boolean
  /** A layout edit is open, so the page list must hold still until it is settled. */
  locked: boolean
  /** A page write is in flight; a second one would race it. */
  busy: boolean
  /** Makes a page: empty, or from the starting layout given. */
  onCreate: (layout?: StartingLayout) => void
  onRename: (name: string) => void
  onDelete: () => void
  onResetEverything: () => void
}

/**
 * Where a page is made, named, thrown away — and where the whole configuration
 * is reset.
 *
 * A menu rather than controls on the tabs themselves: renaming and deleting are
 * occasional, and a tab strip covered in affordances is a strip you cannot
 * click to switch pages, which is the thing it is for.
 *
 * These edits are **written when they are made**, unlike a layout change. A drag
 * is one of hundreds of intermediate positions and needs a session to hold it;
 * "create a page" is already the deliberate, named request that a save button
 * would only ask the operator to repeat.
 *
 * Deleting a page and resetting everything both ask first, in place. Each is
 * written to the one document every browser on the instance shares, and
 * neither can be taken back.
 *
 * Naming a page and renaming one are deliberately the same control. A page is
 * created named after its position — or after the starting layout it came from
 * — and renamed from the field above, which is why creating one leaves this
 * menu open: the next thing an operator does with a new page is call it
 * something.
 *
 * New page is a choice, not a single button: an empty page, or one of the
 * starting layouts. Both are one click, because neither is the other's
 * advanced option — an operator building a page for their workload wants the
 * empty one, and one who wants the old dashboard back wants Standard.
 */
export function PagesMenu({
  page,
  canDelete,
  readOnly,
  locked,
  busy,
  onCreate,
  onRename,
  onDelete,
  onResetEverything,
}: PagesMenuProps) {
  const { open, setOpen, toggle, containerRef } = useDismissablePopover<HTMLDivElement>()

  /** Every action here changes the page the menu is describing, so it gets the
   *  menu out of the way of whatever it did. */
  const andClose = (action: () => void) => () => {
    setOpen(false)
    action()
  }

  const disabled = readOnly || locked || busy
  const reason = readOnly
    ? 'This dashboard is read-only, so its pages cannot be changed.'
    : locked
      ? 'Save or discard your layout changes to add, rename or delete pages.'
      : null

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="text-[10px] uppercase tracking-wider px-2 py-1 rounded border border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors"
      >
        Pages
      </button>

      {open && (
        <section
          aria-label="Page settings"
          className="absolute right-0 top-full z-20 mt-1 w-64 rounded-md border border-white/[0.08] bg-[#0d0d10] p-2 shadow-xl flex flex-col gap-2"
        >
          {reason && <p className="text-[11px] text-amber-300/90 leading-snug">{reason}</p>}

          <RenameField
            // Keyed by the page, so switching pages starts the field from the
            // page now being viewed rather than from the last one.
            key={page.id}
            page={page}
            disabled={disabled}
            onRename={onRename}
          />

          <div className="h-px bg-white/[0.06]" />

          {/* The actions that do *not* close the menu. Creating a page and
              naming it is one job, and the field that names it is right above:
              the menu re-keys to the page that was just made, so the operator
              types over “Page 3” or “Standard” instead of hunting for this menu
              again. */}
          <div role="group" aria-label="New page" className="flex flex-col gap-1">
            <span aria-hidden className="text-[11px] text-zinc-500">
              New page
            </span>
            <div className="flex gap-1.5">
              {STARTING_LAYOUTS.map((layout) => (
                <MenuButton key={layout.name} disabled={disabled} onClick={() => onCreate(layout)}>
                  {layout.name} layout
                </MenuButton>
              ))}
              <MenuButton disabled={disabled} onClick={() => onCreate()}>
                Empty page
              </MenuButton>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <ConfirmAction
              // Keyed by the page, so a question asked about one page is never
              // answered for another.
              key={page.id}
              action={`Delete “${page.name}”`}
              confirm="Delete page"
              question={`${deleteQuestion(page)} This cannot be undone.`}
              label="Confirm delete"
              disabled={disabled || !canDelete}
              onConfirm={andClose(onDelete)}
            />
            {!canDelete && (
              <p className="px-2 text-[10px] text-zinc-600">
                The dashboard always has at least one page.
              </p>
            )}
          </div>

          <div className="h-px bg-white/[0.06]" />

          {/* The reset that takes everything: the stored document is removed,
              and the default preset, which *is* the absence of the document,
              comes back. It takes every arrangement on the instance, including
              colleagues' work. */}
          <ConfirmAction
            action="Reset everything"
            question="Delete every page on this dashboard and go back to the default? This cannot be undone."
            label="Confirm reset"
            disabled={disabled}
            onConfirm={andClose(onResetEverything)}
          />
        </section>
      )}
    </div>
  )
}

/**
 * The page's name, edited in place.
 *
 * A form, so Enter submits — renaming is a one-field job and reaching for a
 * button with the cursor already in the field is friction for nothing. Unlike a
 * panel title, it is not applied on every keystroke: this writes to the server,
 * and a per-character write of a document everyone on the instance shares is not
 * a rename, it is a denial of service.
 */
function RenameField({
  page,
  disabled,
  onRename,
}: {
  page: DashboardPage
  disabled: boolean
  onRename: (name: string) => void
}) {
  const [draft, setDraft] = useState(page.name)
  const unchanged = draft.trim().length === 0 || draft.trim() === page.name

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!disabled && !unchanged) onRename(draft)
      }}
      className="flex flex-col gap-1"
    >
      <label className="flex flex-col gap-1 text-[11px] text-zinc-500">
        <span>Page name</span>
        <input
          type="text"
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          className="w-full bg-white/[0.03] border border-white/[0.06] rounded-md px-2 py-1 text-[11px] text-zinc-200 disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-[#76B900]/60"
        />
      </label>
      <MenuButton disabled={disabled || unchanged} submit>
        Rename
      </MenuButton>
    </form>
  )
}

function MenuButton({
  children,
  disabled = false,
  submit = false,
  onClick,
}: {
  children: React.ReactNode
  disabled?: boolean
  submit?: boolean
  onClick?: () => void
}) {
  return (
    <div className="flex-1">
      <button
        type={submit ? 'submit' : 'button'}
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

/** What deleting `page` takes, said so the operator can tell it is the page they meant. */
function deleteQuestion(page: DashboardPage): string {
  const count = page.panels.length
  if (count === 0) return `Delete “${page.name}”?`
  return `Delete “${page.name}” and its ${count} ${count === 1 ? 'panel' : 'panels'}?`
}
