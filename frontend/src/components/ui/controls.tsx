/**
 * The one set of controls, with every state of DESIGN.md's control table. They
 * are 32 px high, and 44 on a phone. The focus ring is `focus.css`.
 */

import { Check, ChevronDown } from 'lucide-react'
import { useId, type ComponentProps, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

const OFF =
  'disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-45'

const BUTTON = {
  plain: 'border-edge bg-panel hovered:bg-hover pressed:bg-press',
  primary:
    'chosen border-0 hovered:bg-chosen-hover pressed:bg-chosen-press',
  quiet: 'border-transparent hovered:bg-hover pressed:bg-press',
}

const BUTTON_BOX =
  'inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-[7px] rounded-sm border px-3 whitespace-nowrap transition-colors phone:h-11'

interface ButtonProps extends ComponentProps<'button'> {
  /** At most one primary on screen. Quiet is for icons and for removing. */
  kind?: keyof typeof BUTTON
  /** Only an icon inside, named by `aria-label`. */
  square?: boolean
}

export function Button({ kind = 'plain', square = false, className, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        BUTTON_BOX,
        square && 'w-8 px-0 phone:w-11',
        BUTTON[kind],
        OFF,
        className,
      )}
    />
  )
}

const ICON_OR_ROW = 'w-8 px-0 phone:w-full phone:justify-start phone:gap-2 phone:px-2'

/** An icon in the header, and a row with its name in the phone's menu. */
export function IconOrRow({ label, children, ...props }: ButtonProps & { label: string }) {
  return (
    <Button {...props} kind="quiet" title={label} className={ICON_OR_ROW}>
      {children}
      <span className="sr-only phone:not-sr-only">{label}</span>
    </Button>
  )
}

/** The same, for what is at another address. */
export function IconOrRowLink({
  label,
  children,
  ...props
}: ComponentProps<'a'> & { label: string }) {
  return (
    <a {...props} title={label} className={cn(BUTTON_BOX, BUTTON.quiet, ICON_OR_ROW)}>
      {children}
      <span className="sr-only phone:not-sr-only">{label}</span>
    </a>
  )
}

export function TextInput({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      type="text"
      {...props}
      className={cn(
        'h-8 w-full min-w-0 rounded-sm border border-edge bg-band px-[9px] transition-colors placeholder:text-ink-2 hovered:border-ink phone:h-11',
        OFF,
        className,
      )}
    />
  )
}

/** The browser's own select, so a phone brings up its own picker. */
export function Select({
  options,
  className,
  ...props
}: Omit<ComponentProps<'select'>, 'children'> & {
  options: ReadonlyArray<{ value: string; label: string }>
}) {
  return (
    <span className={cn('relative inline-flex min-w-0', className)}>
      <select
        {...props}
        className={cn(
          'h-8 w-full min-w-0 cursor-pointer appearance-none truncate rounded-sm border border-edge bg-panel pr-8 pl-[9px] transition-colors hovered:border-ink hovered:bg-hover pressed:bg-press phone:h-11',
          OFF,
        )}
      >
        {options.map(({ value, label }) => (
          <option key={value} value={value} className="bg-panel text-ink">
            {label}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute inset-y-0 right-2 my-auto" />
    </span>
  )
}

/** One of a few, all in view. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  disabled?: boolean
  onChange: (value: T) => void
}) {
  const name = useId()
  return (
    <fieldset disabled={disabled}>
      <legend className={FIELD_LABEL}>{label}</legend>
      <div className="flex divide-x divide-edge overflow-hidden rounded-sm border border-edge bg-panel has-disabled:opacity-45 has-focus-visible:outline-2 has-focus-visible:outline-offset-2">
        {options.map((option) => (
          <label
            key={option.value}
            className="relative flex h-[30px] flex-1 cursor-pointer items-center justify-center px-1.5 whitespace-nowrap transition-colors not-has-checked:hover:bg-hover not-has-checked:active:bg-press has-checked:chosen has-disabled:cursor-not-allowed phone:h-[42px]"
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
              className="absolute inset-0 cursor-[inherit] opacity-0"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** The name over a control. */
export const FIELD_LABEL = 'mb-[5px] block text-[13px] text-ink-2'

/** A control under its name. The label wraps it, so it needs no id. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className={FIELD_LABEL}>{label}</span>
      {children}
    </label>
  )
}

/** A row of a menu, for a button or a link. */
export const MENU_ROW = cn(
  'flex h-8 w-full cursor-pointer items-center gap-2 rounded-[2px] px-2 text-left transition-colors hovered:bg-hover pressed:bg-press phone:h-11',
  OFF,
)

/** The check on the chosen row. */
export function Chosen() {
  return <Check aria-hidden className="ml-auto" />
}
