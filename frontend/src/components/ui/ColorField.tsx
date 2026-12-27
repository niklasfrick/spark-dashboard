/** What a color is picked with, for the whole dashboard and for one series. */

import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { parseHex, type Hex } from '@/lib/color/oklch'
import { paint, resolveTheme } from '@/lib/color/resolve'
import type { ColorChoice, DashboardColors } from '@/lib/dashboard/colors'
import { cn } from '@/lib/utils'
import { TextInput } from './controls'

/** A square of a color. The chosen one has a frame, so it is not told by its
 *  color alone. */
export const SWATCH =
  'block size-7 shrink-0 cursor-pointer rounded-sm border border-edge bg-clip-content phone:size-11'
export const SWATCH_CHOSEN = 'border-2 border-ink p-0.5'

/** What someone typed as a color. The number sign may be left out. */
const readHex = (text: string) => parseHex(text) ?? parseHex(`#${text.trim()}`)

/**
 * A color to pick, in the browser's own picker or as hex. What is typed stays
 * as it is typed. While it is no color, the last good one stays in use.
 */
export function ColorField({
  label,
  value,
  onChange,
  describedBy,
  children,
}: {
  label: string
  value: Hex
  onChange: (color: Hex) => void
  /** The id of what is said about the color. */
  describedBy?: string
  /** After the fields, in their row. */
  children?: ReactNode
}) {
  const errorId = useId()
  const [typed, setTyped] = useState<{ text: string; over: Hex } | null>(null)
  // Nobody is told off for a color they are still typing.
  const [left, setLeft] = useState(false)

  // Typed text is of no use once the color was changed in another way.
  const parsed = typed ? readHex(typed.text) : undefined
  const text = typed && (parsed ?? typed.over) === value ? typed.text : value
  const wrong = left && readHex(text) === undefined

  const leave = () => {
    if (parsed) setTyped(null)
    setLeft(true)
  }

  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1">{label}</span>
        <input
          type="color"
          aria-label={label}
          aria-describedby={describedBy}
          value={value.toLowerCase()}
          onChange={(event) => {
            const color = parseHex(event.target.value)
            if (color) onChange(color)
          }}
          className={cn(
            SWATCH,
            'appearance-none overflow-hidden bg-transparent p-0 [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0',
          )}
        />
        <TextInput
          aria-label={`${label}, hex`}
          aria-invalid={wrong}
          aria-describedby={cn(describedBy, wrong && errorId)}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => {
            const color = readHex(event.target.value)
            setTyped({ text: event.target.value, over: value })
            if (color) {
              setLeft(false)
              onChange(color)
            }
          }}
          onBlur={leave}
          onKeyDown={(event) => {
            if (event.key === 'Enter') leave()
          }}
          className="w-[88px] phone:w-[104px]"
        />
        {children}
      </div>
      {wrong && (
        <p id={errorId} role="alert" className="mt-1 text-xs">
          Write a color as #RRGGBB.
        </p>
      )}
    </div>
  )
}

/** The button that opens a color to work on. */
export function SwatchButton({
  color,
  open,
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'color'> & { color: Hex; open: boolean }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      title={props['aria-label']}
      {...props}
      style={{ backgroundColor: color }}
      className={cn(SWATCH, 'hovered:border-ink', open && SWATCH_CHOSEN, className)}
    />
  )
}

/**
 * Swatches and the editor one of them has open. Escape closes that first, and
 * goes back to its swatch.
 */
export function SwatchEditing({
  open,
  onClose,
  ...props
}: ComponentProps<'div'> & { open: boolean; onClose: () => void }) {
  return (
    <div
      {...props}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.stopPropagation()
        event.currentTarget.querySelector<HTMLElement>('[aria-expanded=true]')?.focus()
        onClose()
      }}
    />
  )
}

/** Where one color is worked on, under its swatch. All of it stays in view as
 *  notes are added to it. */
export function ColorEditor({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const opened = useRef(false)
  useEffect(() => {
    // Not while the operator is at work elsewhere in the dialog.
    if (opened.current && !ref.current?.contains(document.activeElement)) return
    opened.current = true
    ref.current?.scrollIntoView({ block: 'nearest' })
  })

  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      className="flex scroll-my-3.5 flex-col gap-2 rounded-sm border border-edge p-2.5"
    >
      {children}
    </div>
  )
}

/** How a color is drawn by Day and by Night, on the ground it has there. */
export function DrawnColor({
  colors,
  choice,
}: {
  colors: DashboardColors | undefined
  choice: ColorChoice
}) {
  return (
    <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
      {(['day', 'night'] as const).map((name) => {
        const { color, plot } = paint(resolveTheme(colors, name), choice)
        return (
          <span key={name} className="inline-flex items-center gap-1.5">
            <span className="text-ink-2">{name === 'day' ? 'Day' : 'Night'}</span>
            <svg
              width="28"
              height="16"
              aria-hidden
              className="rounded-[2px]"
              style={{ backgroundColor: plot }}
            >
              <path d="M4 8h20" strokeWidth="2.25" style={{ stroke: color }} />
            </svg>
            {color}
          </span>
        )
      })}
    </p>
  )
}

/** What the operator is told about a color, and hears as it changes. */
export function ColorNotes({ id, notes }: { id: string; notes: readonly string[] }) {
  return (
    <div id={id} role="status" className="flex flex-col gap-1 text-xs">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  )
}
