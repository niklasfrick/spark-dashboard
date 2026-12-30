import { Plus } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/controls'

interface EmptyPageHintProps {
  /** A session is open on this page. */
  editing: boolean
  /** Nothing can be written on this instance; the standing banner says why. */
  readOnly: boolean
  /** Begin a session with the palette open. */
  onAddPanels: () => void
}

/**
 * What a page with no panels says instead of an empty screen. Quiet like the
 * panels' own notices, since an empty page is a state to be in, not an error.
 *
 * It sits over the grid rather than replacing it, so the first panel added
 * lands on a grid that is already mounted.
 */
export function EmptyPage({ children }: { children?: ReactNode }) {
  return (
    // The overlay lets everything through; only the button takes the pointer.
    <div className="absolute inset-0 flex items-center justify-center text-center pointer-events-none">
      <div className="flex flex-col items-center gap-3 px-4">
        <p className="text-lg font-bold">This page has no panels.</p>
        {children}
      </div>
    </div>
  )
}

/**
 * The same with the way out, which is the only part that differs: the button
 * that starts the session where one can be started, and otherwise the reason
 * there is none, never a button that does nothing.
 */
export function EmptyPageHint({ editing, readOnly, onAddPanels }: EmptyPageHintProps) {
  return (
    <EmptyPage>
      {editing ? (
        <p className="text-ink-2">Choose “Add panel” above to place the first one.</p>
      ) : readOnly ? (
        <p className="text-ink-2">This dashboard is read-only, so panels cannot be added.</p>
      ) : (
        <div className="pointer-events-auto">
          <Button kind="primary" onClick={onAddPanels}>
            <Plus aria-hidden />
            Add panels
          </Button>
        </div>
      )}
    </EmptyPage>
  )
}
