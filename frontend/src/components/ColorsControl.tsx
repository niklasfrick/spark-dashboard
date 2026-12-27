import { Check, Palette } from 'lucide-react'
import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import {
  ColorEditor,
  ColorField,
  ColorNotes,
  DrawnColor,
  SwatchButton,
  SwatchEditing,
} from '@/components/ui/ColorField'
import { ConfirmAction } from '@/components/ui/ConfirmAction'
import { Button, FIELD_LABEL, IconOrRow } from '@/components/ui/controls'
import { POPOVER } from '@/components/ui/Popover'
import { useColors } from '@/hooks/useColors'
import { useDismissal } from '@/hooks/useDismissablePopover'
import { useUnloadWarning } from '@/hooks/useUnloadWarning'
import { accentNotes, colorName, slotNotes } from '@/lib/color/notes'
import type { Theme } from '@/lib/color/oklch'
import {
  DEFAULT_PRESET,
  PRESET_IDS,
  PRESETS,
  SLOTS,
  type PresetId,
  type Slot,
} from '@/lib/color/presets'
import { paint, resolveTheme } from '@/lib/color/resolve'
import {
  changeColors,
  sameColors,
  setSlotColor,
  type DashboardColors,
} from '@/lib/dashboard/colors'
import { cn } from '@/lib/utils'

export function ColorsButton({
  open,
  onClick,
  ref,
}: {
  open: boolean
  onClick: () => void
  ref: RefObject<HTMLButtonElement | null>
}) {
  return (
    <IconOrRow
      ref={ref}
      label="Colors"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-expanded={open}
    >
      <Palette aria-hidden />
    </IconOrRow>
  )
}

/** The colors without those of single series, which are not picked here. */
type Draft = Omit<DashboardColors, 'series'>

/** Whether a draft has more than a preset in it. */
const hasOwn = (colors: Draft | undefined) =>
  Boolean(colors?.ground ?? colors?.accent ?? colors?.slots)

/**
 * The colors of the whole dashboard: a preset, and colors of the operator's own
 * in place of any part of it.
 *
 * The page behind it is the preview, so it stands at the edge of that, and on a
 * phone in the lower half, rather than where it was opened. The page can be used
 * meanwhile, and another one gone to. That is why a press outside closes it only
 * while there is nothing to lose, and never on a phone, where the page is scrolled
 * by pressing it and the button this opened from is gone. Closing it puts back
 * what is stored, and asks first where colors the operator made would go with it.
 *
 * An edit session shows the stored colors, because it is about to write them. A
 * draft waits until the session is over.
 */
export function ColorsDialog({
  ref,
  trigger,
  paused,
  readOnly,
  onSave,
  onClose,
}: {
  /** For the button it opened from, which closes it too. */
  ref: Ref<{ leave: () => void }>
  trigger: RefObject<HTMLButtonElement | null>
  /** A layout is being edited. */
  paused: boolean
  /** Nothing can be written on this instance. The colors can still be tried. */
  readOnly: boolean
  onSave: (colors: DashboardColors) => Promise<boolean>
  onClose: () => void
}) {
  const { stored, preview } = useColors()
  const [draft, setDraft] = useState<Draft | null>(null)
  // The last colors of the operator's own. A preset clears them, and this is
  // the way back.
  const [custom, setCustom] = useState<Draft | null>(hasOwn(stored) ? (stored ?? null) : null)
  // How often leaving was asked for since the last change, so that each asks anew.
  const [asked, setAsked] = useState(0)
  const [writing, setWriting] = useState<'saving' | 'failed' | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  const colors = useMemo(
    () => (draft ? { ...draft, series: stored?.series } : stored),
    [draft, stored],
  )
  const dirty = !sameColors(colors, stored)
  const unsavedOwn =
    dirty && custom !== null && !sameColors(custom, stored && { ...stored, series: undefined })
  const leave = () => {
    if (unsavedOwn) setAsked(asked + 1)
    else onClose()
  }
  useImperativeHandle(ref, () => ({ leave }))

  useLayoutEffect(() => {
    if (!dirty || paused || !colors) return
    preview(colors)
    return () => preview(null)
  }, [dirty, paused, colors, preview])

  useEffect(() => {
    if (paused && !dirty) onClose()
  }, [paused, dirty, onClose])

  useUnloadWarning(dirty)
  useDismissal(!paused, trigger, dialogRef, (how) => {
    if (how === 'escape' || !dirty) leave()
  })

  if (paused) return null

  const change = (next: Draft) => {
    setDraft(next)
    if (hasOwn(next)) setCustom(next)
    setAsked(0)
    setWriting(null)
  }

  const save = async () => {
    if (!colors || !dirty || writing === 'saving') return
    setWriting('saving')
    if (await onSave(colors)) onClose()
    else setWriting('failed')
  }

  const isDefault = sameColors(colors && { ...colors, series: undefined }, undefined)

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      tabIndex={-1}
      aria-label="Colors"
      className={cn(
        POPOVER,
        'fixed top-12 right-2 flex max-h-[calc(100dvh-56px)] w-[344px] flex-col phone:inset-x-2 phone:top-auto phone:bottom-2 phone:max-h-[max(55dvh,min(320px,100dvh-16px))] phone:w-auto',
      )}
    >
      <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto overscroll-contain p-3.5">
        <h2 className="text-lg font-bold">Colors</h2>
        <Presets colors={colors} custom={custom} onPick={change} />
        <hr className="border-rule" />
        <OwnColors colors={colors} onChange={change} />
      </div>

      <div className="flex flex-col gap-2.5 border-t border-rule p-3.5 phone:gap-2 phone:py-2.5">
        {writing === 'failed' && !readOnly ? (
          <p role="alert" className="text-xs">
            <strong>The colors were not saved.</strong> They are still here, so you can try again.
          </p>
        ) : (
          (readOnly || dirty) && (
            <p role="status" className="text-xs text-ink-2">
              {readOnly
                ? 'This dashboard is read-only, so colors cannot be saved. You can still try them here.'
                : 'This is a preview. Nothing is saved yet.'}
            </p>
          )
        )}
        {/* The question takes the row: there is no room for it beside the rest. */}
        <div className="flex flex-wrap items-center justify-end gap-2 has-[>[role=group]]:*:[button]:hidden">
          <Button
            kind="quiet"
            aria-disabled={isDefault}
            onClick={() => {
              if (!isDefault) change({ preset: DEFAULT_PRESET })
            }}
            className="mr-auto -ml-3"
          >
            Reset to {PRESETS[DEFAULT_PRESET].name}
          </Button>
          {unsavedOwn ? (
            <ConfirmAction
              key={asked}
              initiallyAsking={asked > 0}
              variant="bar"
              action="Discard"
              confirm="Discard colors"
              cancel="Keep editing"
              question="Discard your colors?"
              label="Confirm discard"
              onConfirm={onClose}
            />
          ) : (
            <Button onClick={onClose}>{dirty ? 'Discard' : 'Close'}</Button>
          )}
          <Button
            kind="primary"
            disabled={readOnly}
            // Not `disabled`: it keeps the focus over a save that fails.
            aria-disabled={!dirty || writing === 'saving'}
            onClick={() => void save()}
          >
            {writing === 'saving' ? 'Saving…' : 'Save colors'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** The one published palette there is. Its presets stand under its name. */
const CATPPUCCIN_IDS = PRESET_IDS.filter((id) => PRESETS[id].family)
const PLAIN_IDS = PRESET_IDS.filter((id) => !PRESETS[id].family)

/** The presets, and the operator's own colors beside them once there are any. */
function Presets({
  colors,
  custom,
  onPick,
}: {
  colors: DashboardColors | undefined
  custom: Draft | null
  onPick: (colors: Draft) => void
}) {
  const name = useId()
  const own = hasOwn(colors)
  const preset = colors?.preset ?? DEFAULT_PRESET
  const tile = (id: PresetId) => (
    <Tile
      key={id}
      group={name}
      label={PRESETS[id].name}
      colors={{ preset: id }}
      chosen={!own && id === preset}
      onPick={onPick}
      bothThemes={PRESETS[id].family !== undefined}
    />
  )

  return (
    <fieldset className="min-w-0">
      <legend className={FIELD_LABEL}>Presets</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {PLAIN_IDS.map(tile)}
        {custom && (
          <Tile group={name} label="Custom" colors={custom} chosen={own} onPick={onPick} />
        )}
      </div>
      <div
        role="group"
        aria-labelledby={`${name}-family`}
        aria-describedby={`${name}-themes`}
        className="mt-3 flex flex-col gap-1.5"
      >
        <p className="flex items-baseline justify-between gap-2 text-ink-2">
          <span id={`${name}-family`} className="text-[13px]">
            Catppuccin
          </span>
          <span id={`${name}-themes`} className="text-xs">
            Latte by day, a dark one by night
          </span>
        </p>
        {CATPPUCCIN_IDS.map(tile)}
      </div>
    </fieldset>
  )
}

/** A set of colors to pick, as it looks in the theme on screen. One with
 *  `bothThemes` is a row that shows Day and then Night, in the order of its name. */
function Tile({
  group,
  label,
  colors,
  chosen,
  onPick,
  bothThemes = false,
}: {
  group: string
  label: string
  colors: Draft
  chosen: boolean
  onPick: (colors: Draft) => void
  bothThemes?: boolean
}) {
  const { name } = useColors().theme
  return (
    <label
      className={cn(
        'relative block cursor-pointer overflow-hidden rounded-sm border border-edge transition-colors hovered:border-ink has-checked:border-ink has-checked:font-bold has-checked:outline has-checked:-outline-offset-2 has-focus-visible:outline-2 has-focus-visible:outline-offset-2',
        bothThemes && 'flex h-9 items-stretch phone:h-11',
      )}
    >
      <input
        type="radio"
        name={group}
        aria-label={label}
        checked={chosen}
        onChange={() => onPick(colors)}
        className="absolute inset-0 cursor-[inherit] opacity-0"
      />
      {bothThemes ? (
        <span className="flex w-32 shrink-0 *:flex-1 phone:w-24">
          <Sample colors={colors} theme="day" />
          <Sample colors={colors} theme="night" />
        </span>
      ) : (
        <Sample colors={colors} theme={name} />
      )}
      <span className="flex h-7 min-w-0 flex-1 items-center gap-1.5 self-center px-2">
        <span className="truncate">{label}</span>
        {chosen && <Check aria-hidden className="ml-auto" />}
      </span>
    </label>
  )
}

/** A panel on its page, with the eight in it. */
function Sample({ colors, theme: name }: { colors: Draft; theme: Theme }) {
  const theme = resolveTheme(colors, name)
  return (
    <span className="flex p-1.5" style={{ backgroundColor: theme.tokens.page }}>
      <span
        className="flex min-h-6 flex-1 gap-0.5 rounded-[2px] p-1"
        style={{ backgroundColor: theme.tokens.panel }}
      >
        {SLOTS.map((slot) => (
          <span
            key={slot}
            className="flex-1"
            style={{ backgroundColor: paint(theme, slot).color }}
          />
        ))}
      </span>
    </span>
  )
}

/** The ground, the accent and the eight, each to replace or put back. */
function OwnColors({
  colors,
  onChange,
}: {
  colors: DashboardColors | undefined
  onChange: (colors: Draft) => void
}) {
  const { theme } = useColors()
  const [open, setOpen] = useState<Slot | null>(null)
  const id = useId()

  return (
    <div className="flex flex-col gap-3.5">
      <div role="group" aria-labelledby={`${id}-own`} className="flex flex-col gap-2">
        <h3 id={`${id}-own`} className="text-[13px] text-ink-2">
          Your own colors
        </h3>
        <ColorField
          label="Background"
          value={colors?.ground ?? theme.tokens.page}
          describedBy={`${id}-ground`}
          onChange={(ground) => onChange(changeColors(colors, { ground }))}
        >
          <ResetOne
            of="background"
            own={colors?.ground !== undefined}
            onReset={() => onChange(changeColors(colors, { ground: undefined }))}
          />
        </ColorField>
        <p id={`${id}-ground`} className="text-xs text-ink-2">
          Gives the page its tone. How light it is stays the same, so text is easy to read.
        </p>
        <ColorField
          label="Accent"
          value={colors?.accent ?? theme.tokens.select}
          describedBy={`${id}-accent`}
          onChange={(accent) => onChange(changeColors(colors, { accent }))}
        >
          <ResetOne
            of="accent"
            own={colors?.accent !== undefined}
            onReset={() => onChange(changeColors(colors, { accent: undefined }))}
          />
        </ColorField>
        <ColorNotes id={`${id}-accent`} notes={accentNotes(colors)} />
      </div>

      <SwatchEditing
        open={open !== null}
        onClose={() => setOpen(null)}
        role="group"
        aria-labelledby={`${id}-series`}
        className="flex flex-col gap-2"
      >
        <h3 id={`${id}-series`} className="text-[13px] text-ink-2">
          Series colors
        </h3>
        <div className="flex justify-between phone:grid phone:grid-cols-4 phone:gap-2">
          {SLOTS.map((slot) => (
            <SwatchButton
              key={slot}
              color={paint(theme, slot).color}
              open={open === slot}
              aria-label={`Series color ${slot}, ${colors?.slots?.[slot] ? 'your own' : colorName(colors, slot)}`}
              onClick={() => setOpen(open === slot ? null : slot)}
              className="phone:w-full"
            />
          ))}
        </div>
        {open && <SlotEditor key={open} colors={colors} slot={open} onChange={onChange} />}
        <p className="text-xs text-ink-2">
          To color a single series, choose Edit layout and open the settings of its panel. It keeps
          that color whatever you pick here.
        </p>
      </SwatchEditing>
    </div>
  )
}

function SlotEditor({
  colors,
  slot,
  onChange,
}: {
  colors: DashboardColors | undefined
  slot: Slot
  onChange: (colors: Draft) => void
}) {
  const { theme } = useColors()
  const notesId = useId()
  const own = colors?.slots?.[slot] !== undefined
  const preset = PRESETS[colors?.preset ?? DEFAULT_PRESET].slotNames[slot - 1]

  return (
    <ColorEditor label={preset}>
      <ColorField
        label={preset}
        value={theme.slots[slot]}
        describedBy={notesId}
        onChange={(color) => onChange(setSlotColor(colors, slot, color))}
      />
      <DrawnColor colors={colors} choice={slot} />
      <ColorNotes id={notesId} notes={slotNotes(colors, slot)} />
      <Button
        aria-disabled={!own}
        onClick={() => {
          if (own) onChange(setSlotColor(colors, slot, undefined))
        }}
        className="self-start"
      >
        Reset to {preset}
      </Button>
    </ColorEditor>
  )
}

/** Not `disabled` while there is nothing to reset, so it keeps the focus after
 *  it was pressed. */
function ResetOne({ of, own, onReset }: { of: string; own: boolean; onReset: () => void }) {
  return (
    <Button
      kind="quiet"
      aria-label={`Reset ${of}`}
      aria-disabled={!own}
      onClick={() => {
        if (own) onReset()
      }}
      className="-mr-2 px-2"
    >
      Reset
    </Button>
  )
}
