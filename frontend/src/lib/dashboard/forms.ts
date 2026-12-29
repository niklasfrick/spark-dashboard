/**
 * The forms a panel can be drawn in, and which of them its data can fill.
 *
 * The offered forms are derived from the panel type's description by one rule,
 * which the settings, the schema reader and the renderer all go through. So a
 * form with nothing to fill it can be neither listed, stored nor drawn.
 *
 * **The form names are persisted**, as a panel's `form`. Adding, renaming or
 * removing one bumps `DASHBOARD_SCHEMA_VERSION`, which says why.
 */

import {
  panelDescription,
  type EngineSeries,
  type HardwareSeries,
  type PanelDescription,
} from './descriptions'
import { isKnownPanelType, isWindowedType } from './panels'

/** Every form a panel can be drawn in, in the order the settings list them. */
export const PANEL_FORMS = [
  'figure',
  'gauge',
  'level',
  'line',
  'area',
  'columns',
  'stacked',
  'heatmap',
  'cells',
  'table',
] as const

export type PanelForm = (typeof PANEL_FORMS)[number]

/** Forms drawn against the panel's time window. */
export type TrendForm = 'line' | 'area' | 'columns' | 'stacked' | 'heatmap'
/** Forms that show current values. */
export type ValueForm = Exclude<PanelForm, TrendForm>

const TREND_FORMS: readonly PanelForm[] = [
  'line',
  'area',
  'columns',
  'stacked',
  'heatmap',
] satisfies TrendForm[]

/** What the settings call each form. */
export const FORM_LABEL: Record<PanelForm, string> = {
  figure: 'Figure',
  gauge: 'Gauge',
  level: 'Level',
  line: 'Line',
  area: 'Area',
  columns: 'Columns',
  stacked: 'Stacked',
  heatmap: 'Heatmap',
  cells: 'Cells',
  table: 'Table',
}

export function isTrendForm(form: PanelForm): form is TrendForm {
  return TREND_FORMS.includes(form)
}

/** The forms this panel type's data can fill, in `PANEL_FORMS` order. Empty for
 *  a bespoke type and for one this build does not implement. */
export function offeredForms(type: string): readonly PanelForm[] {
  const description = panelDescription(type)
  if (!description) return []

  return PANEL_FORMS.filter((form) => {
    if (form === 'table') return true
    if (familyOf(description)) return form === 'level' || form === 'heatmap' || form === 'cells'
    return description.series.some((series) => fills(form, description, series))
  })
}

/**
 * A stored form. Undefined, which is automatic, when it is unreadable or the
 * type does not offer it. A type this build does not implement keeps any known
 * form, because the build that knows the type will want it.
 */
export function readForm(raw: unknown, type: string): PanelForm | undefined {
  const form = PANEL_FORMS.find((known) => known === raw)
  if (form === undefined || !isKnownPanelType(type)) return form
  return offeredForms(type).includes(form) ? form : undefined
}

/** The series an operator can choose between: empty for a type with fewer than
 *  two, and for a family, whose members differ from host to host. */
export function selectableSeries(type: string): readonly { id: string; label: string }[] {
  const series = panelDescription(type)?.series ?? []
  return series.length < 2 ? [] : series.map(({ id, label }) => ({ id, label }))
}

/**
 * The series a panel shows until its operator picks some. All of them, except
 * where some are parts of another: only a stack adds those up and only a table
 * lists them, so any other form shows their sum.
 */
export function defaultSeries(type: string, form: PanelForm | undefined): readonly string[] {
  const description = panelDescription(type)
  if (!description) return []
  const sum = description.parts?.of
  const drawnAs = form ?? description.auto
  return sum && drawnAs !== 'stacked' && drawnAs !== 'table'
    ? [sum]
    : description.series.map(({ id }) => id)
}

/** The series a panel shows: the operator's, or those of its form. */
export function shownSeries(panel: {
  type: string
  form?: PanelForm
  series?: readonly string[]
}): readonly string[] {
  return panel.series ?? defaultSeries(panel.type, panel.form)
}

/**
 * A stored selection in the type's own order, so two equal selections are
 * always the same list. Undefined when it is unreadable, names nothing the type
 * has, or is what the form shows by itself. A type this build does not
 * implement keeps the ids as stored, on the same terms as `readForm`.
 */
export function readSeriesSelection(
  raw: unknown,
  type: string,
  form: PanelForm | undefined,
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  if (!isKnownPanelType(type)) {
    const ids = raw.filter((id): id is string => typeof id === 'string')
    return ids.length > 0 ? ids : undefined
  }

  const known = selectableSeries(type)
  const chosen = known.filter(({ id }) => raw.includes(id)).map(({ id }) => id)
  // Both are in the type's order.
  const isDefault = chosen.join() === defaultSeries(type, form).join()
  return chosen.length === 0 || isDefault ? undefined : chosen
}

/** Whether the form draws this series, for muting the ones it leaves out. */
export function formDraws(
  form: PanelForm | undefined,
  type: string,
  seriesId: string,
): boolean {
  const description = panelDescription(type)
  const series = description?.series.find(({ id }) => id === seriesId)
  if (!description || !series) return false
  // A total that a trend or a gauge has no place for is written under it.
  return fills(form ?? description.auto, description, series) || !hasHistory(series)
}

/** Whether the panel shows a total of tokens, which can be written short. Every
 *  form writes the totals it is given, if only under what it draws. */
export function showsTokenTotal(panel: Parameters<typeof shownSeries>[0]): boolean {
  const shown = shownSeries(panel)
  return (panelDescription(panel.type)?.series ?? []).some(
    ({ id, unit }) => unit === 'tokens' && shown.includes(id),
  )
}

/** Whether the time window reaches what this panel draws: the question the
 *  settings ask before offering the operator a window to choose. */
export function panelUsesWindow(panel: { type: string; form?: PanelForm }): boolean {
  const description = panelDescription(panel.type)
  if (!description) return isWindowedType(panel.type)
  const form = panel.form ?? description.auto
  // A figure's low, peak and average, and a table's columns, are of the window.
  if (form !== 'figure' && form !== 'table') return isTrendForm(form)
  return familyOf(description) !== undefined || description.series.some(hasHistory)
}

type AnySeries = HardwareSeries<never, string> | EngineSeries

/** Whether a series has what the form draws from: the rule everything here
 *  comes down to. A family's members are not fixed series, so the forms only
 *  they fill draw none. */
function fills(form: PanelForm, { parts }: PanelDescription, series: AnySeries): boolean {
  switch (form) {
    case 'figure':
    case 'table':
      return true
    case 'gauge':
    case 'level':
      return series.max !== undefined
    case 'line':
    case 'area':
    case 'columns':
      return hasHistory(series)
    case 'stacked':
      // The sum is the line on top of the stack.
      return (
        parts !== undefined &&
        (parts.series.includes(series.id) || parts.of === series.id) &&
        hasHistory(series)
      )
    case 'heatmap':
    case 'cells':
      return false
  }
}

/** Whether the series is kept over time, on a target that reports it. */
export function hasHistory(series: AnySeries): boolean {
  if (!('source' in series)) return series.history !== undefined
  // A latency keeps a history under every statistic, and goodput keeps none.
  return 'field' in series.source ? series.source.history !== undefined : 'latency' in series.source
}

/** The one family of series a type can have in place of a fixed list. */
export function familyOf(description: PanelDescription) {
  return description.source === 'host' ? description.family : undefined
}
