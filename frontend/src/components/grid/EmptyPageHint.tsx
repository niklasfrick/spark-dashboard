import { BarButton } from './BarButton'

interface EmptyPageHintProps {
  /** A session is open on this page. */
  editing: boolean
  /** Nothing can be written on this instance; the standing banner says why. */
  readOnly: boolean
  /** The page is stacked into one column, where panels cannot be placed. */
  narrow: boolean
  /** Begin a session with the palette open. */
  onAddPanels: () => void
}

/**
 * What a page with no panels says instead of a black screen.
 *
 * One sentence of fact, then the way out, which is the only part that differs:
 * the button that starts the session where one can be started, and otherwise
 * the reason there is none — never a button that does nothing. Quiet like the
 * panels' own notices, since an empty page is a state to be in, not an error.
 *
 * It sits over the grid rather than replacing it, so the first panel added
 * lands on a grid that is already mounted.
 */
export function EmptyPageHint({ editing, readOnly, narrow, onAddPanels }: EmptyPageHintProps) {
  return (
    // The overlay lets everything through; only the button takes the pointer.
    <div className="absolute inset-0 flex items-center justify-center text-center pointer-events-none">
      <div className="flex flex-col items-center gap-3 px-4">
        <p className="text-sm text-zinc-300">This page has no panels.</p>
        {narrow ? (
          <p className="text-xs text-zinc-500">Adding panels needs a wider window.</p>
        ) : editing ? (
          <p className="text-xs text-zinc-500">Choose “Add panel” above to place the first one.</p>
        ) : readOnly ? (
          <p className="text-xs text-zinc-500">
            This dashboard is read-only, so panels cannot be added.
          </p>
        ) : (
          <div className="pointer-events-auto">
            <BarButton onClick={onAddPanels}>Add panels</BarButton>
          </div>
        )}
      </div>
    </div>
  )
}
