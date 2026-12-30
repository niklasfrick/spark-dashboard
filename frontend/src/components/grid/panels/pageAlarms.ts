import type { Alarm } from '@/components/AlarmList'
import { storedSlo } from '@/hooks/useSloSettings'
import type { PageSource } from '@/lib/dashboard/pageSource'
import { panelDescription } from '@/lib/dashboard/descriptions'
import { excursions } from '@/lib/dashboard/limits'
import { resolveReadings, type Described, type SeriesReading } from '@/lib/dashboard/readings'
import { panelTitle, type DashboardPanel } from '@/lib/dashboard/schema'
import type { SelectedTargets } from '@/lib/dashboard/selection'
import { rotationCycle } from '@/lib/engineRotation'
import type { EngineNames } from '@/lib/engineNames'
import { formatReading } from '@/lib/format'
import { engineKey, gpuIndexOf } from '@/lib/identity'
import type { LatencyMode } from '@/lib/latencyMode'
import type { MetricsHistoryStore } from '@/lib/metricsHistoryStore'
import type { MetricsSnapshot } from '@/types/metrics'
import { engineSubject, resolveEnginePanel, resolveEngineTarget } from './useEnginePanel'
import { resolveGpuPanel } from './useGpuPanel'

/** What a page's panels are read against. */
interface PageReadings {
  store: MetricsHistoryStore
  snapshot: MetricsSnapshot
  chosen: SelectedTargets
  source: PageSource | undefined
  statistic: LatencyMode
  names: EngineNames
  /** The page steps through its engines: `useEngineRotation`. */
  rotating: boolean
}

interface Target {
  described: Described
  /** Tells the target from its likes on the page. */
  id: string
  /** The same in words, where there is more than one to tell apart. */
  name: string | null
  /** Its endpoint, for an engine that has the panel only on its turn. */
  engine?: string
}

/**
 * The panels with a value outside its limits, each by its worst one: the panel
 * itself shows the others. A value that several panels show is listed once. In
 * the order of the panels: the list sorts by level.
 */
export function pageAlarms(panels: readonly DashboardPanel[], page: PageReadings): Alarm[] {
  const found = new Map<string, Alarm & { of: string | null }>()
  const targets = panels.flatMap((panel) =>
    targetsOf(panel, page).map((target) => ({ panel, target })),
  )
  for (const { panel, target } of targets) {
    const readings = resolveReadings(target.described, panel)
    // The history says which value it is, whichever panel type shows it.
    const idOf = ({ history, id }: SeriesReading) => history ?? `${panel.type}:${target.id}:${id}`
    const worst = excursions(readings, (key) => page.store.getChartData(key, '15m')).find(
      ({ reading }) => !found.has(idOf(reading)),
    )
    if (worst?.reading.now.state !== 'value') continue
    const { reading, state } = worst
    const { value, unit } = formatReading(worst.reading.now.value, reading.unit)
    found.set(idOf(reading), {
      id: idOf(reading),
      panelId: panel.id,
      level: state.level,
      label: labelOf(panel, target.described, reading),
      value: `${value} ${unit}`.trimEnd(),
      of: target.name,
      engine: target.engine,
    })
  }

  const alarms = [...found.values()]
  return alarms.map(({ of, ...alarm }) => {
    const alike = alarms.some(({ id, label }) => id !== alarm.id && label === alarm.label)
    return (alike || alarm.engine) && of ? { ...alarm, label: `${alarm.label}, ${of}` } : alarm
  })
}

/** The panel's title for the value it is about; the series' own name for one of
 *  several; and both for a part of the value the panel is about. */
function labelOf(panel: DashboardPanel, { description }: Described, reading: SeriesReading) {
  const { series, parts } = description
  if (reading.headline || series.length === 1) return panelTitle(panel)
  const label = series.find(({ id }) => id === reading.id)?.label ?? reading.label
  return parts?.of ? `${panelTitle(panel)} ${label}` : label
}

/** What a panel shows: one target, or while the page rotates each engine that a
 *  following panel has its turn with. Read off the turn alone, an alarm would
 *  come and go with it, and the header would say nothing is wrong in between. */
function targetsOf(panel: DashboardPanel, page: PageReadings): Target[] {
  const turns =
    page.rotating && panel.binding.kind === 'follow' && panelDescription(panel.type)?.source === 'engine'
      ? rotationCycle(page.snapshot.engines).filter((turn) => turn.kind === 'engine')
      : []
  if (turns.length === 0) return [targetOf(panel, page)].filter((target) => target !== null)
  return turns.flatMap((engineTarget) => {
    const target = targetOf(panel, { ...page, chosen: { ...page.chosen, engineTarget } })
    return target ? [{ ...target, engine: engineTarget.endpoint }] : []
  })
}

function targetOf(
  panel: DashboardPanel,
  { snapshot, chosen, source, statistic, names }: PageReadings,
): Target | null {
  const description = panelDescription(panel.type)
  switch (description?.source) {
    case 'gpu': {
      const subject = resolveGpuPanel(panel.binding, snapshot, chosen)
      if (subject.status !== 'resolved') return null
      const name = `GPU ${gpuIndexOf(subject.gpu)}`
      return { described: { description, subject }, id: name, name }
    }
    case 'host':
      return { described: { description, subject: snapshot }, id: 'host', name: null }
    case 'engine': {
      const resolution = resolveEnginePanel(
        resolveEngineTarget(panel.binding, snapshot, chosen, source),
        snapshot,
        panel.type,
      )
      const engine = resolution.status === 'resolved' ? resolution.engine : null
      const slo = storedSlo(engine && engineKey(engine), engine?.model?.name ?? null)
      // An alarm stands in the header, away from the panel that names the model.
      const subject = engineSubject(resolution, statistic, slo, names.nameAlone)
      return subject && { described: { description, subject }, id: subject.historyKey, name: subject.label }
    }
    case undefined:
      return null
  }
}
