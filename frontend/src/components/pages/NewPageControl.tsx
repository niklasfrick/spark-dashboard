import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { newPageName } from '@/lib/dashboard/pages'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { STARTING_LAYOUTS, type StartingLayout } from '@/lib/dashboard/startingLayouts'
import { ADD_PAGE_BUTTON_SIZE } from './tabFit'

interface NewPageControlProps {
  /** The pages there are, for the name a new page gets when none is typed. */
  pages: readonly DashboardPage[]
  /** Nothing can be written on this instance; the standing banner says why. */
  readOnly: boolean
  /** A layout edit is open, so the page list must hold still until it is settled. */
  locked: boolean
  /** A page write is in flight; a second one would race it. */
  busy: boolean
  /** Makes the page and lands on it. Resolves to whether it was stored. */
  onCreate: (layout: StartingLayout | null, name: string) => Promise<boolean>
}

/** What a page can start from: each starting layout, then nothing. The first is preselected. */
const CHOICES: ReadonlyArray<{ label: string; layout: StartingLayout | null }> = [
  ...STARTING_LAYOUTS.map((layout) => ({ label: `${layout.name} layout`, layout })),
  { label: 'Empty page', layout: null },
]

/**
 * The "+" after the last tab, and the small dialog it opens to make a page.
 *
 * A page is **written when it is made**, unlike a layout change. A drag is one
 * of hundreds of intermediate positions and needs a session to hold it;
 * "create a page" is already the deliberate, named request that a save button
 * would only ask the operator to repeat.
 *
 * The dialog asks for a name because the page's URL id is derived from it once,
 * at birth (`lib/dashboard/pages`): a page named here keeps a readable address
 * for life, while one renamed later keeps its automatic id. The name is
 * optional and Standard is preselected, so Enter alone still makes a page.
 *
 * Like any dialog here it renders into the body, placed against the viewport,
 * so on a phone it is not cut off at the header's edge.
 */
export function NewPageControl({ pages, readOnly, locked, busy, onCreate }: NewPageControlProps) {
  const { open, setOpen, toggle, containerRef, popoverRef } =
    useDismissablePopover<HTMLButtonElement>()
  useAnchoredPosition(open, containerRef, popoverRef)

  const close = () => {
    setOpen(false)
    containerRef.current?.focus()
  }

  const reason = readOnly
    ? 'This dashboard is read-only, so pages cannot be added.'
    : locked
      ? 'Save or discard your layout changes to add a page.'
      : null

  return (
    <>
      <button
        ref={containerRef}
        type="button"
        onClick={toggle}
        aria-label="Add page"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Add page"
        // Sized inline, border and padding included: the strip reserves exactly
        // this width for it, and must hold where no stylesheet has loaded.
        style={{
          width: ADD_PAGE_BUTTON_SIZE,
          height: ADD_PAGE_BUTTON_SIZE,
          padding: 0,
          boxSizing: 'border-box',
        }}
        className="flex items-center justify-center rounded-md border border-white/[0.08] text-sm leading-none text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#76B900]/60"
      >
        <span aria-hidden>+</span>
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="New page"
            onKeyDown={(event) => {
              if (event.key === 'Escape') containerRef.current?.focus()
            }}
            style={{ position: 'fixed', width: '16rem' }}
            className="z-50 rounded-md border border-white/[0.08] bg-[#0d0d10]/95 backdrop-blur-sm shadow-xl p-3 text-[11px] text-zinc-200"
          >
            <NewPageForm
              pages={pages}
              reason={reason}
              busy={busy}
              onCreate={async (layout, name) => {
                if (await onCreate(layout, name)) close()
              }}
            />
          </div>,
          document.body,
        )}
    </>
  )
}

/**
 * A form, so Enter in the name field creates the page. Its state starts over
 * each time the dialog opens, because the dialog unmounts when it closes.
 */
function NewPageForm({
  pages,
  reason,
  busy,
  onCreate,
}: {
  pages: readonly DashboardPage[]
  /** Why nothing can be made right now, or null when it can. */
  reason: string | null
  busy: boolean
  onCreate: (layout: StartingLayout | null, name: string) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [chosen, setChosen] = useState(CHOICES[0])
  const blocked = reason !== null

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!blocked && !busy) void onCreate(chosen.layout, name)
      }}
      className="flex flex-col gap-2"
    >
      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
        New page
      </div>

      {reason && <p className="text-amber-300/90 leading-snug">{reason}</p>}

      <label className="flex flex-col gap-1 text-zinc-500">
        <span>Name</span>
        <input
          type="text"
          value={name}
          // The name it gets when none is typed, which is also what its
          // address is made from.
          placeholder={newPageName(pages, chosen.layout)}
          disabled={blocked}
          autoFocus
          onChange={(event) => setName(event.target.value)}
          className="w-full bg-white/[0.03] border border-white/[0.06] rounded-md px-2 py-1 text-zinc-200 placeholder:text-zinc-600 disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-[#76B900]/60"
        />
      </label>

      <fieldset disabled={blocked} className="flex flex-col gap-1">
        <legend className="mb-1 text-zinc-500">Start from</legend>
        {CHOICES.map((choice) => {
          const selected = choice === chosen
          return (
            <label
              key={choice.label}
              className={`flex items-center gap-2 px-2 py-1.5 rounded border transition-colors ${
                blocked
                  ? 'border-white/[0.04] text-zinc-600 cursor-not-allowed'
                  : selected
                    ? 'border-[#76B900]/50 bg-[#76B900]/10 text-zinc-100 cursor-pointer'
                    : 'border-white/[0.08] text-zinc-300 hover:bg-white/[0.06] cursor-pointer'
              }`}
            >
              <input
                type="radio"
                name="new-page-start"
                checked={selected}
                onChange={() => setChosen(choice)}
                className="accent-[#76B900] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#76B900]/60"
              />
              {choice.label}
            </label>
          )
        })}
      </fieldset>

      <button
        type="submit"
        disabled={blocked || busy}
        className={`w-full px-2 py-1.5 rounded border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#76B900]/60 ${
          blocked || busy
            ? 'border-white/[0.04] text-zinc-600 cursor-not-allowed'
            : 'bg-[#76B900]/20 hover:bg-[#76B900]/30 border-[#76B900]/40 text-[#cfe98a]'
        }`}
      >
        Create page
      </button>
    </form>
  )
}
