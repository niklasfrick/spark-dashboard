import { useState, type ReactNode } from 'react'

export interface ConfirmActionProps {
  /** The button that asks. Also the danger button that does it, unless `confirm` names that. */
  action: string
  /** The danger button's text, when it should read differently from `action`. */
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
  /**
   * Where it sits. A menu stacks the question over full-width buttons. A bar
   * keeps it on one line in the edit bar's own small buttons, with the first
   * button as quiet as its neighbours until it asks.
   */
  variant?: Variant
  /** Does it. A promise holds both buttons disabled until it settles. */
  onConfirm: () => void | Promise<unknown>
}

type Variant = 'menu' | 'bar'

type Step = 'idle' | 'backed-out' | 'asking' | 'acting'

/**
 * A destructive action that asks in place before it is done.
 *
 * The first click swaps the button for a sentence naming what goes, the danger
 * button and Cancel. Focus moves to Cancel, so a second Enter backs out rather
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
  variant = 'menu',
  onConfirm,
}: ConfirmActionProps) {
  const [step, setStep] = useState<Step>('idle')

  if (step === 'idle' || step === 'backed-out') {
    return (
      <ActionButton
        variant={variant}
        tone={variant === 'bar' ? 'normal' : 'danger'}
        disabled={disabled}
        autoFocus={autoFocus || step === 'backed-out'}
        onClick={() => setStep('asking')}
      >
        {action}
      </ActionButton>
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
      // The bar's question and its buttons wrap onto two lines on a narrow
      // screen rather than running off it. Inline, because that fit is measured
      // in the browser test project, which runs no Tailwind build.
      style={variant === 'bar' ? BAR_GROUP : undefined}
      className={variant === 'bar' ? undefined : 'flex flex-col gap-1.5'}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || acting) return
        // Backing out of the question, not closing whatever holds it.
        event.stopPropagation()
        setStep('backed-out')
      }}
    >
      <p
        style={variant === 'bar' ? { whiteSpace: 'nowrap' } : undefined}
        className={
          variant === 'bar' ? 'text-xs text-zinc-300' : 'text-[11px] text-zinc-300 leading-snug'
        }
      >
        {question}
      </p>
      <div
        style={variant === 'bar' ? BAR_BUTTONS : undefined}
        className={variant === 'bar' ? undefined : 'flex gap-1.5'}
      >
        <ActionButton
          variant={variant}
          tone="danger"
          disabled={disabled || acting}
          onClick={() => void act()}
        >
          {confirm}
        </ActionButton>
        <ActionButton
          variant={variant}
          disabled={acting}
          autoFocus
          onClick={() => setStep('backed-out')}
        >
          {cancel}
        </ActionButton>
      </div>
    </div>
  )
}

function ActionButton({
  children,
  disabled,
  autoFocus,
  tone = 'normal',
  variant,
  onClick,
}: {
  children: ReactNode
  disabled: boolean
  autoFocus?: boolean
  tone?: 'normal' | 'danger'
  variant: Variant
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      autoFocus={autoFocus}
      className={`${
        variant === 'bar'
          ? 'text-[10px] uppercase tracking-wider px-2 py-1 whitespace-nowrap'
          : 'flex-1 text-left px-2 py-1.5 text-[11px]'
      } rounded border transition-colors ${
        disabled
          ? 'border-white/[0.04] text-zinc-600 cursor-not-allowed'
          : tone === 'danger'
            ? 'border-red-500/30 text-red-300 hover:bg-red-500/10'
            : 'border-white/[0.08] text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-100'
      }`}
    >
      {children}
    </button>
  )
}

const BAR_GROUP: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 8,
  minWidth: 0,
}

const BAR_BUTTONS: React.CSSProperties = { display: 'flex', gap: 8 }
