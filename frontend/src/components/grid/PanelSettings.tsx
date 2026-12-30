import { Trash2 } from 'lucide-react'
import { Fragment, useId, useState } from 'react'
import {
  ColorEditor,
  ColorField,
  ColorNotes,
  DrawnColor,
  SWATCH,
  SWATCH_CHOSEN,
  SwatchButton,
  SwatchEditing,
} from '@/components/ui/ColorField'
import { Button, Field, FIELD_LABEL, Segmented, Select, TextInput } from '@/components/ui/controls'
import { useColors } from '@/hooks/useColors'
import { useEngineNames } from '@/hooks/useEngineNames'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import { colorName, seriesNotes } from '@/lib/color/notes'
import { SLOTS } from '@/lib/color/presets'
import { paint } from '@/lib/color/resolve'
import { bindingChoices, bindingFromChoice } from '@/lib/dashboard/bindingChoices'
import type { PanelBinding } from '@/lib/dashboard/bindings'
import {
  chosenColor,
  colorLevel,
  presetSlot,
  type ColorChoice,
  type ColorLevel,
} from '@/lib/dashboard/colors'
import { panelDescription } from '@/lib/dashboard/descriptions'
import {
  FORM_LABEL,
  familyOf,
  formDraws,
  offeredForms,
  panelUsesWindow,
  selectableSeries,
  shownSeries,
  showsTokenTotal,
  type PanelForm,
} from '@/lib/dashboard/forms'
import { defaultPanelTitle, panelBindingKind } from '@/lib/dashboard/panels'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { snapshotGpus } from '@/lib/identity'
import { cn } from '@/lib/utils'
import { TIME_WINDOWS, TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'
import { PHONE } from './breakpoint'
import { FormIcon } from './FormIcon'
import type { PanelHeader } from './panelFrame'

/** What an edit session lets the operator change about one panel. */
export interface PanelEdits {
  onRename: (title: string) => void
  /** Undefined is automatic. */
  onFormChange: (form: PanelForm | undefined) => void
  onSeriesChange: (series: readonly string[]) => void
  /** The color of one series, in this panel alone. */
  onColorChange: (seriesId: string, color: ColorChoice) => void
  /** The panel's own color for a series, made that of the series everywhere. */
  onColorSpread: (seriesId: string) => void
  /** The color of a series, one level back. */
  onColorReset: (seriesId: string) => void
  /** Whether token totals are always written short. */
  onTotalsChange: (shorten: boolean) => void
  onWindowChange: (window: TimeWindow) => void
  onRepoint: (binding: PanelBinding) => void
  onRemove: () => void
}

interface PanelSettingsProps extends PanelEdits {
  panel: DashboardPanel
  /** What the panel says it draws just now. Null while it draws nothing. */
  drawn: Pick<PanelHeader, 'form' | 'insteadOf' | 'lacks' | 'crowd' | 'totalsLackRoom'> | null
  onClose: () => void
}

/**
 * What one panel is, as opposed to where it sits: its title, the chart it is
 * drawn as, the series in it and their colors, how it writes its token totals, the
 * span it covers, and what it is pointed at.
 * Every choice shows in the panel at once.
 *
 * It opens beside the panel's gear rather than inside the panel, because a
 * panel can legitimately be one cell tall and a form that size is unusable
 * (`GridPanel` places it). The title field takes focus, as the first of the
 * controls, except on a phone, whose keyboard would cover the panel.
 *
 * Removal is offered here as well as by the bin on the frame, and either way the
 * edit bar can put the last removed panel back.
 *
 * Only the controls that mean something for this panel are shown: a host-wide
 * panel has nothing to pin, and a log tail has no window to cover. A control
 * that changes nothing is worse than no control at all.
 */
export function PanelSettings({
  panel,
  drawn,
  onRename,
  onFormChange,
  onSeriesChange,
  onColorChange,
  onColorSpread,
  onColorReset,
  onTotalsChange,
  onWindowChange,
  onRepoint,
  onRemove,
  onClose,
}: PanelSettingsProps) {
  // What the operator is typing, spaces and all. The stored title is trimmed —
  // a blank one means "never renamed" — so a field reading back from it would
  // swallow every space at the moment it was typed. Mounted each time the
  // settings open, so the field starts from the panel's own title.
  const [draft, setDraft] = useState(panel.title ?? '')
  const phone = useMediaQuery(PHONE)

  // The held snapshot, frozen with the rest of the page: the targets on offer
  // hold still while the operator is choosing between them.
  const snapshot = useLatestSnapshot()
  const source = bindingChoices(
    panelBindingKind(panel.type),
    panel.binding,
    snapshot ? snapshotGpus(snapshot) : [],
    snapshot?.engines ?? [],
    useEngineNames(),
  )

  return (
    <div className="flex flex-col gap-3">
      <Field label="Title">
        <TextInput
          value={draft}
          autoFocus={!phone}
          // The type's own default, shown as the placeholder: clearing the
          // field is how a panel goes back to it, so it has to be visible.
          placeholder={defaultPanelTitle(panel.type)}
          onChange={(event) => {
            setDraft(event.target.value)
            onRename(event.target.value)
          }}
        />
      </Field>

      <ChartType panel={panel} drawn={drawn} onChange={onFormChange} />
      <Series
        panel={panel}
        onChange={onSeriesChange}
        onColorChange={onColorChange}
        onColorSpread={onColorSpread}
        onColorReset={onColorReset}
      />

      {showsTokenTotal(panel) && (
        <TokenTotals
          shorten={panel.shortenTotals ?? false}
          totalsLackRoom={drawn?.totalsLackRoom ?? false}
          onChange={onTotalsChange}
        />
      )}

      {panelUsesWindow(panel) && (
        <Segmented
          label="Time window"
          value={panel.window}
          onChange={onWindowChange}
          options={TIME_WINDOWS.map((window) => ({
            value: window,
            label: `${TIME_WINDOW_SECONDS[window] / 60} min`,
          }))}
        />
      )}

      {source.choices.length > 0 && (
        <Field label="Source">
          <Select
            className="w-full"
            value={source.value}
            onChange={(event) => onRepoint(bindingFromChoice(event.target.value))}
            options={source.choices}
          />
        </Field>
      )}

      {/* On a phone it stays in view: most headers there have no bin. */}
      <div className="flex items-center justify-between border-t border-rule pt-3 phone:sticky phone:-bottom-3.5 phone:-mx-3.5 phone:-mb-3.5 phone:bg-panel phone:px-3.5 phone:pb-3">
        <Button kind="quiet" onClick={onRemove} className="-ml-3">
          <Trash2 aria-hidden />
          Remove panel
        </Button>
        <Button onClick={onClose}>Done</Button>
      </div>
    </div>
  )
}

/** The chart type as tiles: the one recommended for the panel, then each its
 *  data can fill. */
function ChartType({
  panel,
  drawn,
  onChange,
}: Pick<PanelSettingsProps, 'panel' | 'drawn'> & { onChange: PanelEdits['onFormChange'] }) {
  const name = useId()
  const auto = panelDescription(panel.type)?.auto
  if (!auto) return null

  return (
    <fieldset>
      <legend className={FIELD_LABEL}>Chart type</legend>
      <div className="grid grid-cols-4 gap-1.5">
        {[undefined, ...offeredForms(panel.type)].map((form) => (
          <label
            key={form ?? 'auto'}
            className="relative flex h-[58px] cursor-pointer flex-col items-center justify-center gap-1 rounded-sm border border-edge bg-panel text-[13px] transition-colors not-has-checked:hover:bg-hover not-has-checked:active:bg-press has-checked:chosen has-checked:border-0 has-focus-visible:outline-2 has-focus-visible:outline-offset-2"
          >
            <input
              type="radio"
              name={name}
              checked={form === panel.form}
              onChange={() => onChange(form)}
              aria-describedby={form ? undefined : `${name}-note`}
              className="absolute inset-0 cursor-[inherit] opacity-0"
            />
            <FormIcon form={form ?? 'auto'} />
            {form ? FORM_LABEL[form] : 'Auto'}
          </label>
        ))}
      </div>
      <p id={`${name}-note`} role="status" className="mt-1.5 text-xs text-ink-2">
        {formNote(panel.form, auto, drawn)}
      </p>
    </fieldset>
  )
}

/** Which chart type Auto is, or why the panel shows another than the chosen one,
 *  and what would bring that back. */
function formNote(
  chosen: PanelForm | undefined,
  auto: PanelForm,
  drawn: PanelSettingsProps['drawn'],
): string {
  if (!chosen) return `Auto shows ${NOUN[drawn?.form ?? auto]} here.`
  if (!drawn?.form || !drawn.insteadOf) return `Auto would show ${NOUN[auto]}.`
  if (drawn.crowd) {
    return `Too small for ${NOUN[chosen]} with ${drawn.crowd} series. Show one series or enlarge the panel.`
  }
  return drawn.lacks === 'room'
    ? `Too small for ${NOUN[chosen]}. Enlarge the panel.`
    : `No ${NEEDS[chosen]} here for ${NOUN[chosen]}. Showing ${NOUN[drawn.form]}.`
}

const NOUN: Record<PanelForm, string> = {
  figure: 'a figure',
  gauge: 'a gauge',
  level: 'a level',
  line: 'a line',
  area: 'an area',
  columns: 'columns',
  stacked: 'a stack',
  heatmap: 'a heatmap',
  cells: 'cells',
  table: 'a table',
}

/** What the data has to bring. DESIGN.md, "Chart forms". */
const NEEDS: Record<PanelForm, string> = {
  figure: 'value',
  gauge: 'full scale',
  level: 'full scale',
  line: 'history',
  area: 'history',
  columns: 'history',
  stacked: 'second part',
  heatmap: 'history',
  cells: 'value',
  table: 'value',
}

/** A box to check with its name, both of them the target. */
const CHECK_ROW =
  '-ml-1.5 flex h-7 cursor-pointer items-center gap-2 rounded-[2px] px-1.5 transition-colors hovered:bg-hover has-disabled:cursor-not-allowed phone:h-11'
const CHECK_BOX = 'size-4 shrink-0 cursor-[inherit]'

type ColorEdits = Pick<PanelEdits, 'onColorChange' | 'onColorSpread' | 'onColorReset'>

/** What of the panel has a color to pick, where it has no series to choose
 *  between: its one series, or the whole family. */
function singleSeries({ type, form }: DashboardPanel): { id: string; label: string } | undefined {
  const description = panelDescription(type)
  if (!description || selectableSeries(type).length > 0) return undefined
  const drawnAs = form ?? description.auto
  // One value in words alone has no color.
  if (drawnAs === 'figure' || drawnAs === 'table') return undefined
  const family = familyOf(description)
  return family ? { id: '*', label: family.label } : description.series[0]
}

/** Which of its series the panel shows, and the color of each that it draws. */
function Series({
  panel,
  onChange,
  ...edits
}: {
  panel: DashboardPanel
  onChange: PanelEdits['onSeriesChange']
} & ColorEdits) {
  const { colors, theme } = useColors()
  const [open, setOpen] = useState<string | null>(null)
  const choices = selectableSeries(panel.type)
  const single = singleSeries(panel)
  const rows = single ? [single] : choices
  if (rows.length === 0) return null
  const shown = shownSeries(panel)

  return (
    <SwatchEditing open={open !== null} onClose={() => setOpen(null)}>
      <fieldset>
        <legend className={FIELD_LABEL}>{single ? 'Color' : 'Series'}</legend>
        <div className="flex flex-col gap-1">
          {rows.map(({ id, label }) => {
            const checked = shown.includes(id)
            const drawn = single !== undefined || formDraws(panel.form, panel.type, id)
            // A panel with no series would be an empty box.
            const last = checked && shown.length === 1
            const colored = single !== undefined || (checked && drawn)
            const choice = chosenColor(colors, panel, id)
            return (
              <Fragment key={id}>
                <div className="flex items-center gap-2">
                  {single ? (
                    <span className="flex-1">{label}</span>
                  ) : (
                    <label
                      title={last ? 'A panel shows at least one series' : undefined}
                      className={cn(CHECK_ROW, 'min-w-0 flex-1')}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={last}
                        onChange={() =>
                          onChange(checked ? shown.filter((other) => other !== id) : [...shown, id])
                        }
                        className={CHECK_BOX}
                      />
                      <span className={drawn ? undefined : 'text-ink-2'}>{label}</span>
                      {!drawn && (
                        <span className="ml-auto text-xs text-ink-2">Not in this chart type</span>
                      )}
                    </label>
                  )}
                  {colored && (
                    <SwatchButton
                      color={paint(theme, choice).color}
                      open={open === id}
                      aria-label={`Color of ${label}: ${colorName(colors, choice)}`}
                      onClick={() => setOpen(open === id ? null : id)}
                    />
                  )}
                </div>
                {colored && open === id && (
                  <SeriesColor panel={panel} seriesId={id} label={label} {...edits} />
                )}
              </Fragment>
            )
          })}
        </div>
      </fieldset>
    </SwatchEditing>
  )
}

/** How token totals are written: always short, or in full where the panel can
 *  hold that. */
function TokenTotals({
  shorten,
  totalsLackRoom,
  onChange,
}: {
  shorten: boolean
  totalsLackRoom: boolean
  onChange: PanelEdits['onTotalsChange']
}) {
  const note = useId()
  return (
    <div>
      <label className={CHECK_ROW}>
        <input
          type="checkbox"
          checked={shorten}
          onChange={() => onChange(!shorten)}
          aria-describedby={note}
          className={CHECK_BOX}
        />
        Shorten token totals
      </label>
      <p id={note} role="status" className="text-xs text-ink-2">
        {totalsLackRoom
          ? 'Too small for the full number. Enlarge the panel.'
          : '4.6M instead of 4,598,242.'}
      </p>
    </div>
  )
}

/** The color of one series: another of the eight, or one of the operator's own,
 *  and how far it reaches. */
function SeriesColor({
  panel,
  seriesId,
  label,
  onColorChange,
  onColorSpread,
  onColorReset,
}: { panel: DashboardPanel; seriesId: string; label: string } & ColorEdits) {
  const { colors, theme } = useColors()
  const id = useId()
  const choice = chosenColor(colors, panel, seriesId)
  const level = colorLevel(colors, panel, seriesId)
  // What a reset goes back to.
  const before =
    level === 'panel'
      ? chosenColor(colors, { type: panel.type }, seriesId)
      : presetSlot(panel.type, seriesId)

  return (
    <ColorEditor label={`Color of ${label}`}>
      <div role="radiogroup" aria-label="Series colors" className="flex flex-wrap gap-[7px]">
        {SLOTS.map((slot) => (
          <label
            key={slot}
            title={colorName(colors, slot)}
            style={{ backgroundColor: paint(theme, slot).color }}
            className={cn(
              SWATCH,
              'relative hovered:border-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-2',
              slot === choice && SWATCH_CHOSEN,
            )}
          >
            <input
              type="radio"
              name={id}
              aria-label={colorName(colors, slot)}
              checked={slot === choice}
              onChange={() => onColorChange(seriesId, slot)}
              className="absolute inset-0 cursor-[inherit] opacity-0"
            />
          </label>
        ))}
      </div>
      <ColorField
        label="Own color"
        value={typeof choice === 'string' ? choice : theme.slots[choice]}
        describedBy={`${id}-notes`}
        onChange={(color) => onColorChange(seriesId, color)}
      />
      <DrawnColor colors={colors} choice={choice} />
      <ColorNotes
        id={`${id}-notes`}
        notes={[reach(level, panel.type), ...seriesNotes(colors, panel, seriesId)]}
      />
      {/* Neither is `disabled` while it has nothing to do, so each keeps the
          focus after it was pressed. */}
      <div className="flex flex-wrap gap-2">
        <Button
          aria-disabled={level !== 'panel'}
          onClick={() => {
            if (level === 'panel') onColorSpread(seriesId)
          }}
        >
          Use everywhere
        </Button>
        <Button
          aria-disabled={level === 'preset'}
          onClick={() => {
            if (level !== 'preset') onColorReset(seriesId)
          }}
        >
          {level === 'preset' ? 'Reset' : `Reset to ${colorName(colors, before)}`}
        </Button>
      </div>
    </ColorEditor>
  )
}

/** Where a color holds. */
function reach(level: ColorLevel, type: string): string {
  switch (level) {
    case 'panel':
      return 'Only in this panel.'
    case 'everywhere':
      return `On every ${defaultPanelTitle(type)} panel.`
    case 'preset':
      return 'From the preset.'
  }
}
