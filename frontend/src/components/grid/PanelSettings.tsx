import { Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { Button, Field, FIELD_LABEL, Segmented, Select, TextInput } from '@/components/ui/controls'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import { bindingChoices, bindingFromChoice } from '@/lib/dashboard/bindingChoices'
import type { PanelBinding } from '@/lib/dashboard/bindings'
import { panelDescription } from '@/lib/dashboard/descriptions'
import {
  FORM_LABEL,
  formDraws,
  isTrendForm,
  offeredForms,
  panelUsesWindow,
  selectableSeries,
  shownSeries,
  type PanelForm,
} from '@/lib/dashboard/forms'
import { defaultPanelTitle, panelBindingKind } from '@/lib/dashboard/panels'
import { overlaid } from '@/lib/dashboard/readings'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { snapshotGpus } from '@/lib/identity'
import { TIME_WINDOWS, TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'
import { PHONE } from './breakpoint'
import { FormIcon } from './FormIcon'
import type { PanelHeader } from './panelFrame'
import { SeriesKey } from './PanelHeader'

/** What an edit session lets the operator change about one panel. */
export interface PanelEdits {
  onRename: (title: string) => void
  /** Undefined is automatic. */
  onFormChange: (form: PanelForm | undefined) => void
  onSeriesChange: (series: readonly string[]) => void
  onWindowChange: (window: TimeWindow) => void
  onRepoint: (binding: PanelBinding) => void
  onRemove: () => void
}

interface PanelSettingsProps extends PanelEdits {
  panel: DashboardPanel
  /** What the panel says it draws just now. Null while it draws nothing. */
  drawn: Pick<PanelHeader, 'form' | 'insteadOf' | 'lacks' | 'crowd'> | null
  onClose: () => void
}

/**
 * What one panel is, as opposed to where it sits: its title, the chart it is
 * drawn as, the series in it, the span it covers, and what it is pointed at.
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
      <ShownSeries panel={panel} onChange={onSeriesChange} />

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

      <div className="flex items-center justify-between border-t border-rule pt-3">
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
            className="relative flex h-[58px] cursor-pointer flex-col items-center justify-center gap-1 rounded-sm border border-edge bg-panel text-[13px] transition-colors not-has-checked:hover:bg-hover not-has-checked:active:bg-press has-checked:border-select has-checked:bg-select has-checked:text-on-select has-focus-visible:outline-2 has-focus-visible:outline-offset-2"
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

/** Which of its series the panel shows, each with the mark it is drawn with. */
function ShownSeries({
  panel,
  onChange,
}: {
  panel: DashboardPanel
  onChange: PanelEdits['onSeriesChange']
}) {
  const all = selectableSeries(panel.type)
  if (all.length === 0) return null
  const shown = shownSeries(panel)
  const marks = seriesMarks(panel, shown)

  return (
    <fieldset>
      <legend className={FIELD_LABEL}>Series</legend>
      {all.map(({ id, label }) => {
        const checked = shown.includes(id)
        const drawn = formDraws(panel.form, panel.type, id)
        // A panel with no series would be an empty box.
        const last = checked && shown.length === 1
        const mark = marks.get(id)
        return (
          <label
            key={id}
            title={last ? 'A panel shows at least one series' : undefined}
            className="-mx-1.5 flex h-7 cursor-pointer items-center gap-2 rounded-[2px] px-1.5 transition-colors hovered:bg-hover has-disabled:cursor-not-allowed phone:h-11"
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={last}
              onChange={() =>
                onChange(checked ? shown.filter((other) => other !== id) : [...shown, id])
              }
              className="size-4 shrink-0 cursor-[inherit]"
            />
            <span className={drawn ? undefined : 'text-ink-2'}>{label}</span>
            {mark && <SeriesKey {...mark} />}
            {!drawn && <span className="ml-auto text-xs text-ink-2">Not in this chart type</span>}
          </label>
        )
      })}
    </fieldset>
  )
}

/** The key of each series that shares a plot with others, as the panel draws
 *  it: a line among up to three, or a part of the stack under its sum's line. */
function seriesMarks(
  { type, form }: DashboardPanel,
  shown: readonly string[],
): Map<string, { index: number; kind: 'line' | 'part' }> {
  const description = panelDescription(type)
  const drawnAs = form ?? description?.auto
  if (!description || !drawnAs || !isTrendForm(drawnAs)) return new Map()

  const drawn = description.series.filter(
    ({ id }) => shown.includes(id) && formDraws(drawnAs, type, id),
  )
  if (drawnAs === 'stacked') {
    const sum = description.parts?.of
    const parts = drawn.filter(({ id }) => id !== sum)
    return new Map(
      drawn.map((series) => [
        series.id,
        series.id === sum
          ? { index: 0, kind: 'line' }
          : { index: parts.indexOf(series), kind: 'part' },
      ]),
    )
  }
  // Rows of their own are told apart by their names.
  if (!overlaid(drawnAs, drawn)) return new Map()
  return new Map(drawn.map(({ id }, index) => [id, { index, kind: 'line' }]))
}
