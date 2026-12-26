import { useState } from 'react'
import { ConfirmAction } from '@/components/ui/ConfirmAction'
import { ANCHORED_POPOVER, useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import type { PageActions } from '@/hooks/usePageActions'
import {
  pageSourceChoices,
  pageSourceFromChoice,
  type PageSourceChoice,
} from '@/lib/dashboard/pageSource'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { BarButton } from './BarButton'

interface PageConfigProps {
  page: DashboardPage
  /** Where the page's tab sits, counted from zero. */
  position: number
  pageCount: number
  /** False for the only page there is: deleting it would leave nothing to show. */
  canDelete: boolean
  /** No save can succeed on this instance; the standing banner says why. */
  readOnly: boolean
  actions: Pick<
    PageActions,
    'busy' | 'rename' | 'move' | 'setSource' | 'remove' | 'resetEverything'
  >
}

/**
 * Everything about the page in view: its name, where its tab sits, what it
 * shows, deleting it, and, under a divider, resetting the whole dashboard.
 *
 * It sits beside “Edit layout” but is deliberately not part of an edit
 * session. Each of these is a deliberate, named request, so it is **written
 * when it is made** (see `lib/dashboard/pages`), and works without opening a
 * session that locks the page list. The popover closes on a successful write
 * and stays open over a failed one, so the operator is looking at what did not
 * take. Moving is the exception: it stays open, so a page can be walked several
 * places along in a row.
 *
 * Deleting the page and resetting the dashboard both ask first, in place. Each
 * is written to the one document every browser on the instance shares, and
 * neither can be taken back.
 */
export function PageConfig({
  page,
  position,
  pageCount,
  canDelete,
  readOnly,
  actions,
}: PageConfigProps) {
  const { open, setOpen, toggle, containerRef, popoverRef } = useDismissablePopover<
    HTMLDivElement,
    HTMLElement
  >()
  useAnchoredPosition(open, containerRef, popoverRef)

  const snapshot = useLatestSnapshot()
  const { value, choices } = pageSourceChoices(page.source, snapshot?.engines ?? [])

  const disabled = readOnly || actions.busy
  const closeIfWritten = async (write: Promise<boolean>) => {
    if (await write) setOpen(false)
  }

  return (
    <div ref={containerRef} className="shrink-0">
      <BarButton onClick={toggle} expanded={open}>
        Page config
      </BarButton>

      {open && (
        <section
          ref={popoverRef}
          aria-label="Page configuration"
          style={{ ...ANCHORED_POPOVER, width: '18rem' }}
          className="z-20 rounded-md border border-white/[0.08] bg-[#0d0d10] p-2 shadow-xl flex flex-col gap-2"
        >
          {readOnly && (
            <p className="text-[11px] text-amber-300/90 leading-snug">
              This dashboard is read-only, so the page cannot be reconfigured.
            </p>
          )}

          <RenameField
            page={page}
            disabled={disabled}
            onRename={(name) => void closeIfWritten(actions.rename(name))}
          />

          <Divider />

          <div className="flex flex-col gap-1" role="group" aria-label="Tab position">
            <p className="text-[11px] text-zinc-500 leading-snug">
              <span role="status">
                Tab {position + 1} of {pageCount}.
              </span>{' '}
              The first tab is what the dashboard opens on in a browser that has not picked a
              page yet.
            </p>
            <div className="flex gap-1">
              <MoveButton
                label="Move left"
                readOnly={readOnly}
                unavailable={actions.busy || position === 0}
                onMove={() => void actions.move('left')}
              />
              <MoveButton
                label="Move right"
                readOnly={readOnly}
                unavailable={actions.busy || position >= pageCount - 1}
                onMove={() => void actions.move('right')}
              />
            </div>
          </div>

          <Divider />

          <div className="flex flex-col gap-1" role="group" aria-label="Model shown">
            <p className="text-[11px] text-zinc-500 leading-snug">
              What panels on this page show, unless they are pinned to an engine of their own.
            </p>
            {choices.map((choice) => (
              <SourceOption
                key={choice.value}
                choice={choice}
                selected={choice.value === value}
                disabled={disabled}
                onChoose={() => {
                  if (choice.value === value) return
                  void closeIfWritten(actions.setSource(pageSourceFromChoice(choice.value)))
                }}
              />
            ))}
          </div>

          <Divider />

          <div className="flex flex-col gap-1">
            <ConfirmAction
              action={`Delete “${page.name}”`}
              confirm="Delete page"
              question={`${deleteQuestion(page)} This cannot be undone.`}
              label="Confirm delete"
              disabled={disabled || !canDelete}
              onConfirm={() => closeIfWritten(actions.remove())}
            />
            {!canDelete && (
              <p className="px-2 text-[10px] text-zinc-600">
                The dashboard always has at least one page.
              </p>
            )}
          </div>

          <Divider />

          {/* The reset that takes everything: the stored document is removed,
              and the default preset, which *is* the absence of the document,
              comes back. It takes every arrangement on the instance, including
              colleagues' work, which is why it sits apart from this page's own
              controls. */}
          <ConfirmAction
            action="Reset dashboard"
            question="Delete every page on this dashboard and go back to the default? This cannot be undone."
            label="Confirm reset"
            disabled={disabled}
            onConfirm={() => closeIfWritten(actions.resetEverything())}
          />
        </section>
      )}
    </div>
  )
}

function Divider() {
  return <div className="shrink-0 h-px bg-white/[0.06]" />
}

/**
 * The page's name, edited in place.
 *
 * A form, so Enter submits. Unlike a panel title, it is not applied on every
 * keystroke: this writes to the server, and a per-character write of a
 * document everyone on the instance shares is not a rename.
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
  const off = disabled || unchanged

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!off) onRename(draft)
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
          className="w-full bg-white/[0.03] border border-white/[0.06] rounded-md px-2 py-1 text-[11px] text-zinc-200 disabled:opacity-50"
        />
      </label>
      <button
        type="submit"
        disabled={off}
        className={`w-full text-left px-2 py-1.5 rounded text-[11px] border transition-colors ${
          off
            ? 'border-white/[0.04] text-zinc-600 cursor-not-allowed'
            : 'border-white/[0.08] text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-100'
        }`}
      >
        Rename
      </button>
    </form>
  )
}

/**
 * One step along the tab strip. While a write is in flight, and at either end,
 * it is marked unavailable rather than `disabled`, so it keeps keyboard focus
 * and the operator can press it again without finding their place. Only a
 * read-only instance, where no move can ever be written, disables it outright.
 */
function MoveButton({
  label,
  readOnly,
  unavailable,
  onMove,
}: {
  label: string
  readOnly: boolean
  unavailable: boolean
  onMove: () => void
}) {
  const off = readOnly || unavailable
  return (
    <button
      type="button"
      disabled={readOnly}
      aria-disabled={off}
      onClick={() => {
        if (!off) onMove()
      }}
      className={`flex-1 px-2 py-1.5 rounded text-[11px] border transition-colors ${
        off
          ? 'border-white/[0.04] text-zinc-600 cursor-not-allowed'
          : 'border-white/[0.08] text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-100'
      }`}
    >
      {label}
    </button>
  )
}

function SourceOption({
  choice,
  selected,
  disabled,
  onChoose,
}: {
  choice: PageSourceChoice
  selected: boolean
  disabled: boolean
  onChoose: () => void
}) {
  return (
    <button
      type="button"
      onClick={onChoose}
      disabled={disabled}
      aria-pressed={selected}
      className={`w-full text-left px-2 py-1.5 rounded text-[11px] border transition-colors ${
        selected
          ? 'border-[#76B900]/50 bg-[#76B900]/10'
          : disabled
            ? 'border-white/[0.04] cursor-not-allowed'
            : 'border-white/[0.08] hover:bg-white/[0.06]'
      } ${
        // An absent target stays offered — hiding it is how a page silently
        // ends up showing something else — but it is marked as what it is.
        choice.absent
          ? 'text-amber-300'
          : disabled && !selected
            ? 'text-zinc-600'
            : selected
              ? 'text-zinc-100'
              : 'text-zinc-300 hover:text-zinc-100'
      }`}
    >
      {choice.label}
    </button>
  )
}

/** What deleting `page` takes, said so the operator can tell it is the page they meant. */
function deleteQuestion(page: DashboardPage): string {
  const count = page.panels.length
  if (count === 0) return `Delete “${page.name}”?`
  return `Delete “${page.name}” and its ${count} ${count === 1 ? 'panel' : 'panels'}?`
}
