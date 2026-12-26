import { Pencil, Undo2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { Clock } from '@/components/Clock'
import { Button } from '@/components/ui/controls'
import { useEngineRotation } from '@/hooks/useEngineRotation'
import { GRID_MAX_ROWS, type PanelSize } from '@/lib/dashboard/grid'
import type { PanelType } from '@/lib/dashboard/panels'
import { ConfirmAction } from '@/components/ui/ConfirmAction'
import { EngineRotationControl } from './EngineRotationControl'
import { PanelPalette } from './PanelPalette'

/**
 * Something the page had no room for, named by the title the operator reads.
 *
 * A drop and an addition are told apart because the advice differs: a refused
 * drag has somewhere else to go, while a panel that will not fit anywhere needs
 * room made for it first. A refused Undo needs room too, but made without
 * removing anything, since another removal would replace the one being undone.
 *
 * An addition or an Undo carries the size it was looking for, because that is
 * the half the operator cannot see: a space freed by a smaller panel is not
 * room for a bigger one, and without the size a refusal right after a removal
 * reads as the page not noticing the removal.
 */
export type Refusal =
  | { kind: 'drop'; title: string }
  | { kind: 'add' | 'restore'; title: string; size: PanelSize }

interface EditModeBarProps {
  /** The page being edited. */
  pageName: string
  editing: boolean
  /** The session differs from the stored page, so discarding it loses work. */
  dirty: boolean
  /** No save can succeed on this instance; the standing banner says why. */
  readOnly: boolean
  /** A save is in flight, so the session must not be written twice. */
  saving: boolean
  /**
   * The page is stacked into one column. A session edits the desktop
   * arrangement there like anywhere else, but a drag would author cells in a
   * column derived from it, so moving and resizing wait for a wider screen.
   */
  narrow: boolean
  /** What the page would not take, or null when nothing stands refused. */
  refused: Refusal | null
  /** The title of the last panel removed in this session, which Undo puts back. */
  removed: string | null
  /**
   * The page-level configuration control, shown beside “Edit layout”. Withheld
   * while a session is open: everything in it writes the document immediately,
   * and mid-session the document under the unsaved panels must hold still.
   */
  tools?: ReactNode
  /** The alarms or the lost connection. The header shows them itself while the
   *  page is only being read. */
  status?: ReactNode
  /** The session was begun to add panels, so the palette opens with it. */
  paletteOpen: boolean
  onBegin: () => void
  onAdd: (type: PanelType) => void
  onUndoRemove: () => void
  onSave: () => void
  onDiscard: () => void
}

/**
 * The one affordance that turns a page from something you read into something
 * you rearrange, and the only place a layout is written from.
 *
 * Edit mode is explicit because the alternative is not: with panels that are
 * interactive on every pixel — chart tooltips, log filters, engine tabs — an
 * always-draggable grid fights all of them, and a stray drag would rewrite a
 * configuration everyone on this instance shares. For the same reason there is
 * no autosave: an intermediate drag position must never become what a colleague
 * loads.
 */
export function EditModeBar({
  pageName,
  editing,
  dirty,
  readOnly,
  saving,
  narrow,
  refused,
  removed,
  tools,
  status,
  paletteOpen,
  onBegin,
  onAdd,
  onUndoRemove,
  onSave,
  onDiscard,
}: EditModeBarProps) {
  // Called in both modes: it owns the rotation clock, which holds the page on
  // its target while an edit freezes it.
  const rotation = useEngineRotation()

  if (!editing) {
    return (
      <>
        <EngineRotationControl rotation={rotation} />
        {tools}
        <Button onClick={onBegin} className={MENU_ROW_ON_PHONE}>
          <Pencil aria-hidden />
          Edit layout
        </Button>
      </>
    )
  }

  return (
    // On a phone the controls wrap under the sentence rather than running off
    // the row.
    <div className="flex min-w-0 items-center gap-3 phone:flex-wrap phone:gap-x-2 phone:gap-y-1.5 phone:py-1.5 phone:pl-2">
      <h1 className="max-w-[24ch] shrink-0 truncate text-[15px] font-bold">Editing {pageName}</h1>
      <Said
        narrow={narrow}
        readOnly={readOnly}
        refused={refused}
        removed={removed}
        onUndoRemove={onUndoRemove}
      />
      {status}

      <div className="ml-auto flex shrink-0 items-center gap-2 phone:w-full phone:shrink phone:flex-wrap phone:justify-end">
        {/* Offered at any width: the palette chooses the slot by the same rule
            wherever it is opened, in the desktop arrangement being edited, so
            adding on the stacked column places nothing by hand. */}
        <PanelPalette onAdd={onAdd} initiallyOpen={paletteOpen} />
        {/* A session with nothing in it ends in one click. One that would lose
            work asks first, in place, because the bar is where the operator is
            already looking. */}
        {dirty ? (
          <ConfirmAction
            variant="bar"
            action="Discard"
            confirm="Discard changes"
            cancel="Keep editing"
            question="Discard your changes?"
            label="Confirm discard"
            disabled={saving}
            onConfirm={onDiscard}
          />
        ) : (
          <Button onClick={onDiscard} disabled={saving}>
            Discard
          </Button>
        )}
        {/* Saving is safe on the stacked column too: the session holds the
            desktop arrangement, and nothing the column does is recorded into
            it. */}
        <Button kind="primary" onClick={onSave} disabled={readOnly || saving}>
          {saving ? 'Saving…' : 'Save layout'}
        </Button>
      </div>
    </div>
  )
}

/** Edit layout sits in the menu there, among rows. */
const MENU_ROW_ON_PHONE =
  'phone:w-full phone:justify-start phone:gap-2 phone:border-transparent phone:px-2'

/**
 * The one sentence the bar has room for: the answer to what the operator just
 * did, and otherwise that nothing on the page is moving.
 */
function Said({
  narrow,
  readOnly,
  refused,
  removed,
  onUndoRemove,
}: Pick<EditModeBarProps, 'narrow' | 'readOnly' | 'refused' | 'removed' | 'onUndoRemove'>) {
  // The refusal outranks everything else the bar could be saying: it is the
  // answer to what the operator just tried to do. It is an alert rather than a
  // quiet status because the alternative, a panel that slides back or one that
  // never appears with no explanation, reads as a broken interaction rather
  // than as a page with no room. It wraps rather than truncating, because the
  // advice is the half that matters and it comes last.
  if (refused) {
    return (
      <div role="alert" className="flex min-w-0 items-center gap-2 text-xs whitespace-normal">
        <p>
          {/* What the drop message says is only what is certain: the grid
              refuses a drop it cannot fit under the row cap *and* one the
              panels around it cannot make way for, and this side cannot tell
              which, so the wording covers both. */}
          <strong>
            No room for “{refused.title}” {refused.kind === 'drop' ? 'there' : 'on this page'}.
          </strong>{' '}
          {refused.kind === 'drop' ? (
            <>
              The page is {GRID_MAX_ROWS} rows tall and the panels around it cannot make way. Try
              somewhere else, or make one of them smaller.
            </>
          ) : (
            <>
              It needs an empty area {cells(refused.size.w, 'column')} wide and{' '}
              {cells(refused.size.h, 'row')} tall.{' '}
              {refused.kind === 'add'
                ? 'Remove a panel, or make one smaller, and add it again.'
                : 'Make a panel smaller, and undo again.'}
            </>
          )}
        </p>
        {/* The refusal takes the Undo line's place, so a removal it would
            otherwise hide keeps its way back here. Not beside a refused Undo,
            which is that same removal failing to come back. */}
        {removed && refused.kind !== 'restore' && (
          <UndoButton onClick={onUndoRemove}>Undo removing “{removed}”</UndoButton>
        )}
      </div>
    )
  }

  // Next to the refusal, the answer to what the operator just did: a removal
  // they may not have meant. It stays until the next removal replaces it, or
  // the session ends, so a removal noticed late can still be taken back.
  if (removed) {
    return (
      <div role="status" className="flex min-w-0 items-center gap-1">
        {/* The title gives way before Undo does: a long one is cut short, and
            the way to take the removal back stays on screen. */}
        <span className="truncate">Removed “{removed}”.</span>
        <UndoButton onClick={onUndoRemove}>Undo</UndoButton>
      </div>
    )
  }

  return (
    <p className="min-w-0 truncate text-ink-2">
      {readOnly ? (
        'This dashboard is read-only, so a rearranged layout cannot be saved.'
      ) : narrow ? (
        // The one thing that works differently here, and where to go for it.
        'Move and resize on a wider screen.'
      ) : (
        <>
          Charts are paused at <Clock />
        </>
      )}
    </p>
  )
}

function UndoButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button kind="quiet" onClick={onClick} className="px-2">
      <Undo2 aria-hidden />
      {children}
    </Button>
  )
}

/** A count of grid cells in words: “1 row”, “3 columns”. */
function cells(count: number, unit: 'column' | 'row'): string {
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}
