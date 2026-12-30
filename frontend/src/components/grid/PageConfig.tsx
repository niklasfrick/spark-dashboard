import { ArrowLeft, ArrowRight, Settings } from 'lucide-react'
import { useState } from 'react'
import { ConfirmAction } from '@/components/ui/ConfirmAction'
import { Button, Chosen, Field, IconOrRow, MENU_ROW, TextInput } from '@/components/ui/controls'
import { Popover } from '@/components/ui/Popover'
import { useEngineNames } from '@/hooks/useEngineNames'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import type { PageActions } from '@/hooks/usePageActions'
import { useSite } from '@/hooks/useSite'
import {
  pageSourceChoices,
  pageSourceFromChoice,
} from '@/lib/dashboard/pageSource'
import type { DashboardPage } from '@/lib/dashboard/schema'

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
export function PageConfig(props: PageConfigProps) {
  return (
    <Popover
      label="Page configuration"
      width={320}
      trigger={(trigger) => (
        <IconOrRow {...trigger} label="Page config">
          <Settings aria-hidden />
        </IconOrRow>
      )}
    >
      {(close) => <PageConfigForm {...props} close={close} />}
    </Popover>
  )
}

function PageConfigForm({
  page,
  position,
  pageCount,
  canDelete,
  readOnly,
  actions,
  close,
}: PageConfigProps & { close: () => void }) {
  const { deleteWarning } = useSite()
  const snapshot = useLatestSnapshot()
  const { value, choices } = pageSourceChoices(
    page.source,
    snapshot?.engines ?? [],
    useEngineNames(),
  )

  const disabled = readOnly || actions.busy
  const closeIfWritten = async (write: Promise<boolean>) => {
    if (await write) close()
  }

  return (
    <div className="flex flex-col gap-3">
      {readOnly && <p>This dashboard is read-only, so the page cannot be reconfigured.</p>}

      <RenameField
        page={page}
        disabled={disabled}
        onRename={(name) => void closeIfWritten(actions.rename(name))}
      />

      <Rule />

      <div className="flex flex-col gap-2" role="group" aria-label="Tab position">
        <p className="text-xs text-ink-2">
          <span role="status">
            Tab {position + 1} of {pageCount}.
          </span>{' '}
          The first tab is what the dashboard opens on in a browser that has not picked a page yet.
        </p>
        <div className="flex gap-2">
          <MoveButton
            readOnly={readOnly}
            unavailable={actions.busy || position === 0}
            onMove={() => void actions.move('left')}
          >
            <ArrowLeft aria-hidden />
            Move left
          </MoveButton>
          <MoveButton
            readOnly={readOnly}
            unavailable={actions.busy || position >= pageCount - 1}
            onMove={() => void actions.move('right')}
          >
            Move right
            <ArrowRight aria-hidden />
          </MoveButton>
        </div>
      </div>

      <Rule />

      <div role="group" aria-label="Model shown">
        <p className="mb-1 text-xs text-ink-2">
          What panels on this page show, unless they are pinned to an engine of their own.
        </p>
        <div className="-mx-2">
          {choices.map((choice) => (
            <button
              key={choice.value}
              type="button"
              disabled={disabled}
              aria-pressed={choice.value === value}
              onClick={() => {
                if (choice.value === value) return
                void closeIfWritten(actions.setSource(pageSourceFromChoice(choice.value)))
              }}
              className={MENU_ROW}
            >
              <span className="truncate" title={choice.label}>
                {choice.label}
              </span>
              {choice.value === value && <Chosen />}
            </button>
          ))}
        </div>
      </div>

      <Rule />

      <div>
        <ConfirmAction
          action={`Delete “${page.name}”`}
          confirm="Delete page"
          question={
            <>
              {deleteQuestion(page)} {deleteWarning}
            </>
          }
          label="Confirm delete"
          disabled={disabled || !canDelete}
          onConfirm={() => closeIfWritten(actions.remove())}
        />
        {!canDelete && (
          <p className="text-xs text-ink-2">The dashboard always has at least one page.</p>
        )}
      </div>

      <Rule />

      {/* The reset that takes everything: the stored document is removed, and
          the default preset, which *is* the absence of the document, comes
          back. It takes every arrangement on the instance, including
          colleagues' work, which is why it sits apart from this page's own
          controls. */}
      <ConfirmAction
        action="Reset dashboard"
        question={
          <>
            Delete every page on this dashboard and go back to the default? {deleteWarning}
          </>
        }
        label="Confirm reset"
        disabled={disabled}
        onConfirm={() => closeIfWritten(actions.resetEverything())}
      />
    </div>
  )
}

function Rule() {
  return <hr className="border-rule" />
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
      className="flex items-end gap-2"
    >
      <div className="flex-1">
        <Field label="Page name">
          <TextInput
            value={draft}
            disabled={disabled}
            onChange={(event) => setDraft(event.target.value)}
          />
        </Field>
      </div>
      <Button type="submit" disabled={off}>
        Rename
      </Button>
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
  readOnly,
  unavailable,
  onMove,
  children,
}: {
  readOnly: boolean
  unavailable: boolean
  onMove: () => void
  children: React.ReactNode
}) {
  const off = readOnly || unavailable
  return (
    <Button
      disabled={readOnly}
      aria-disabled={off}
      onClick={() => {
        if (!off) onMove()
      }}
      className="flex-1"
    >
      {children}
    </Button>
  )
}

/** What deleting `page` takes, said so the operator can tell it is the page they meant. */
function deleteQuestion(page: DashboardPage): string {
  const count = page.panels.length
  if (count === 0) return `Delete “${page.name}”?`
  return `Delete “${page.name}” and its ${count} ${count === 1 ? 'panel' : 'panels'}?`
}
