import type { ReactNode } from 'react'
import { GRID_MAX_ROWS } from '@/lib/dashboard/grid'
import type { PanelType } from '@/lib/dashboard/panels'
import { ConfirmAction } from '@/components/ui/ConfirmAction'
import { BarButton } from './BarButton'
import { PanelPalette } from './PanelPalette'

/**
 * Something the page had no room for, named by the title the operator reads.
 *
 * A drop and an addition are told apart because the advice differs: a refused
 * drag has somewhere else to go, while a panel that will not fit anywhere needs
 * room made for it first. A refused Undo needs room too, but made without
 * removing anything, since another removal would replace the one being undone.
 */
export interface Refusal {
  kind: 'drop' | 'add' | 'restore'
  title: string
}

interface EditModeBarProps {
  editing: boolean
  /** The session differs from the stored page, so discarding it loses work. */
  dirty: boolean
  /** No save can succeed on this instance; the standing banner says why. */
  readOnly: boolean
  /** A save is in flight, so the session must not be written twice. */
  saving: boolean
  /**
   * The page is stacked into one column, where a drag would author a layout
   * that has nothing to do with the desktop arrangement being edited.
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
  pageConfig?: ReactNode
  /**
   * This browser's engine rotation control, shown beside the page config.
   * Mounted in both modes, unlike the page config: it owns the rotation clock,
   * which has to outlive an edit session to hold the page where it was, so it
   * withholds itself while one is open rather than being withheld here.
   */
  rotation?: ReactNode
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
  editing,
  dirty,
  readOnly,
  saving,
  narrow,
  refused,
  removed,
  pageConfig,
  rotation,
  paletteOpen,
  onBegin,
  onAdd,
  onUndoRemove,
  onSave,
  onDiscard,
}: EditModeBarProps) {
  return (
    <div style={BAR} className="shrink-0 pb-2 min-h-7">
      <div style={STATUS}>
        <Status
          editing={editing}
          narrow={narrow}
          readOnly={readOnly}
          refused={refused}
          removed={removed}
          onUndoRemove={onUndoRemove}
        />
      </div>

      <div style={CONTROLS}>
        {rotation}
        {editing ? (
          <>
            {/* The rule for the collapsed column is about *cells*, not about
                editing: adding chooses a slot, so it is withheld there exactly
                as a drag is, and the operator is not placing panels into a
                layout they cannot see. What a panel *is* — its title, window
                and source — is not geometry, so its settings stay available at
                any width. */}
            {!narrow && <PanelPalette onAdd={onAdd} initiallyOpen={paletteOpen} />}
            {/* A session with nothing in it ends in one click. One that would
                lose work asks first, in place, because the bar is where the
                operator is already looking. */}
            {dirty ? (
              <ConfirmAction
                variant="bar"
                action="Discard"
                confirm="Discard changes"
                cancel="Keep editing"
                question="Discard your unsaved changes to this page?"
                label="Confirm discard"
                disabled={saving}
                onConfirm={onDiscard}
              />
            ) : (
              <BarButton onClick={onDiscard} disabled={saving}>
                Discard
              </BarButton>
            )}
            {/* Narrow suspends the session rather than ending it: the stacked
                column is not the layout being edited, so there is nothing there
                worth writing, and the work survives until the window is wide
                again. */}
            <BarButton primary onClick={onSave} disabled={readOnly || saving || narrow}>
              {saving ? 'Saving…' : 'Save layout'}
            </BarButton>
          </>
        ) : (
          <>
            {/* Unlike editing, the page's configuration is not geometry, so it
                stays available on the stacked column too. */}
            {pageConfig}
            {!narrow && <BarButton onClick={onBegin}>Edit layout</BarButton>}
          </>
        )}
      </div>
    </div>
  )
}

function Status({
  editing,
  narrow,
  readOnly,
  refused,
  removed,
  onUndoRemove,
}: Pick<
  EditModeBarProps,
  'editing' | 'narrow' | 'readOnly' | 'refused' | 'removed' | 'onUndoRemove'
>) {
  // The refusal outranks everything else the bar could be saying: it is the
  // answer to what the operator just tried to do. It is an alert rather than a
  // quiet status because the alternative — a panel that slides back, or one
  // that never appears, with no explanation — reads as a broken interaction
  // rather than as a page with no room. It wraps rather than truncating,
  // because the advice is the half that matters and it comes last.
  if (refused) {
    return (
      <p role="alert" className="text-xs text-amber-300">
        {/* One sentence of fact, then the advice, which is the only half that
            differs. What the drop message says is only what is certain: the
            grid refuses a drop it cannot fit under the row cap *and* one the
            panels around it cannot make way for, and this side cannot tell
            which — so the wording covers both. */}
        No room for “{refused.title}”{refused.kind === 'drop' ? ' there' : ' on this page'}. The
        page is {GRID_MAX_ROWS} rows tall{' '}
        {refused.kind === 'drop'
          ? 'and the panels around it cannot make way — try somewhere else, or make one of them smaller.'
          : refused.kind === 'add'
            ? 'and has no free space that size — remove a panel, or make one smaller, and add it again.'
            : 'and has no free space that size — make a panel smaller, and undo again.'}
      </p>
    )
  }

  // Next to the refusal, the answer to what the operator just did: a removal
  // they may not have meant. It stays until the next removal replaces it, or
  // the session ends, so a removal noticed late can still be taken back.
  if (removed) {
    return (
      <p role="status" style={UNDO_LINE} className="text-xs text-zinc-400">
        {/* The title gives way before Undo does: a long one is cut short, and
            the way to take the removal back stays on screen. */}
        <span className="truncate">Removed “{removed}”.</span>{' '}
        <button
          type="button"
          onClick={onUndoRemove}
          style={{ flexShrink: 0 }}
          className="text-zinc-200 underline underline-offset-2 hover:text-white"
        >
          Undo
        </button>
      </p>
    )
  }

  if (narrow) {
    return (
      <p className="text-xs text-zinc-500 truncate">
        Panels are stacked to fit this screen. Rearranging needs a wider window.
      </p>
    )
  }

  if (!editing) return <span />

  return (
    <p className="text-xs text-zinc-400 truncate">
      {readOnly
        ? 'This dashboard is read-only, so a rearranged layout cannot be saved.'
        : 'Drag a panel to move it, or its bottom-right corner to resize it. Nothing is saved until you save.'}
    </p>
  )
}

// The bar's geometry is inline rather than Tailwind: whether it fits a phone
// screen is measured in the browser test project, which runs no Tailwind build.

/**
 * The status and the controls share a row while there is room, and the
 * controls wrap under the status on a narrow screen rather than running off it.
 */
const BAR: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  columnGap: 12,
  rowGap: 4,
}

/**
 * The status takes what the controls leave, truncating, until less than this
 * is left — then it takes the row to itself, which is when it says the most.
 */
const STATUS: React.CSSProperties = { flex: '1 1 192px', minWidth: 0 }

/** Right-aligned, on the status's row or its own, and wrapping when even that is too narrow. */
const CONTROLS: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 8,
  marginLeft: 'auto',
  minWidth: 0,
}

const UNDO_LINE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: '0.25em',
  minWidth: 0,
}
