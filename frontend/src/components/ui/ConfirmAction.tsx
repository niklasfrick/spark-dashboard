import { Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Button } from './controls'

export interface ConfirmActionProps {
  /** The button that asks. Also the button that does it, unless `confirm` names that. */
  action: string
  /** That button's text, when it should read differently from `action`. */
  confirm?: string
  /** The button that backs out, when "Cancel" would not say what staying means. */
  cancel?: string
  /** The sentence that names what goes. */
  question: ReactNode
  /** The accessible name of the question, such as "Confirm reset". */
  label: string
  /** Neither ask nor act. Cancel stays available. */
  disabled?: boolean
  /** Focus the button when it first appears, as the first stop of a dialog. */
  autoFocus?: boolean
  /** Ask at once, where something other than this button asked for the action. */
  initiallyAsking?: boolean
  /**
   * Where it sits. In a menu it is a quiet row that removes something, and the
   * question stands over its buttons. In a bar it is a button like its
   * neighbours, and the question stands beside them.
   */
  variant?: 'menu' | 'bar'
  /** Does it. A promise holds both buttons disabled until it settles. */
  onConfirm: () => void | Promise<unknown>
}

type Step = 'idle' | 'backed-out' | 'asking' | 'acting'

/**
 * A destructive action that asks in place before it is done.
 *
 * The first click swaps the button for a sentence naming what goes, the button
 * that does it and Cancel. Focus moves to Cancel, so a second Enter backs out rather
 * than destroys. Cancel or Escape puts the button back and returns focus to it.
 * No modal: a confirmation the operator has to find in one is one they learn to
 * dismiss without reading.
 */
export function ConfirmAction({
  action,
  confirm = action,
  cancel = 'Cancel',
  question,
  label,
  disabled = false,
  autoFocus = false,
  initiallyAsking = false,
  variant = 'menu',
  onConfirm,
}: ConfirmActionProps) {
  const [step, setStep] = useState<Step>(initiallyAsking ? 'asking' : 'idle')

  const bar = variant === 'bar'

  if (step === 'idle' || step === 'backed-out') {
    return (
      <Button
        kind={bar ? 'plain' : 'quiet'}
        // Pulled out by its own padding, so the icon lines up with the text above it.
        className={bar ? undefined : '-mx-3 w-[calc(100%+24px)] justify-start'}
        disabled={disabled}
        autoFocus={autoFocus || step === 'backed-out'}
        onClick={() => setStep('asking')}
      >
        {!bar && <Trash2 aria-hidden />}
        <span className="truncate">{action}</span>
      </Button>
    )
  }

  const acting = step === 'acting'
  const act = async () => {
    setStep('acting')
    try {
      await onConfirm()
    } finally {
      setStep('idle')
    }
  }

  return (
    <div
      role="group"
      aria-label={label}
      className={
        bar
          ? 'flex min-w-0 flex-wrap items-center justify-end gap-2 phone:order-last phone:w-full'
          : 'flex flex-col gap-2'
      }
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || acting) return
        // Backing out of the question, not closing whatever holds it.
        event.stopPropagation()
        setStep('backed-out')
      }}
    >
      <p>{question}</p>
      <div className="flex gap-2">
        <Button disabled={disabled || acting} onClick={() => void act()}>
          {confirm}
        </Button>
        <Button disabled={acting} autoFocus onClick={() => setStep('backed-out')}>
          {cancel}
        </Button>
      </div>
    </div>
  )
}
