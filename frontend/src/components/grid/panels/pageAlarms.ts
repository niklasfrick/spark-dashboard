import type { Alarm } from '@/components/AlarmList'
import { storedSlo } from '@/hooks/useSloSettings'
import type { PageSource } from '@/lib/dashboard/pageSource'
import { panelDescription } from '@/lib/dashboard/descriptions'
import { excursions } from '@/lib/dashboard/limits'
import { resolveReadings, type Described, type SeriesReading } from '@/lib/dashboard/readings'
import { panelTitle, type DashboardPanel } from '@/lib/dashboard/schema'
import type { SelectedTargets } from '@/lib/dashboard/selection'
import { formatReading } from '@/lib/format'
import { engineKey, gpuIndexOf } from '@/lib/identity'
import type { LatencyMode } from '@/lib/latencyMode'
import type { MetricsHistoryStore } from '@/lib/metricsHistoryStore'
import type { MetricsSnapshot } from '@/types/metrics'
import { engineSubject, resolveEnginePanel, resolveEngineTarget } from './useEnginePanel'
import { resolveGpuPanel } from './useGpuPanel'

/** What a page's panels are read against. */
export interface PageReadings {
  store: MetricsHistoryStore
  snapshot: MetricsSnapshot
  chosen: SelectedTargets
  source: PageSource | undefined
  statistic: LatencyMode
}

interface Target {
  described: Described
  /** Tells the target from its likes on the page. */
  id: string
  /** The same in words, where there is more than one to tell apart. */
  name: string | null
}

/**
 * Every value the panels show that is outside its limits, once, however many
 * of them show it. In the order of the panels: the list sorts by level.
 */
export function pageAlarms(panels: readonly DashboardPanel[], page: PageReadings): Alarm[] {
  const found = new Map<string, Alarm & { of: string | null }>()
  for (const panel of panels) {
    const target = targetOf(panel, page)
    if (!target) continue
    const readings = resolveReadings(target.described, panel.series)
    const outside = excursions(readings, (key) => page.store.getChartData(key, '15m'))
    for (const { reading, state } of outside) {
      // The history says which value it is, whichever panel type shows it.
      const id = reading.history ?? `${panel.type}:${target.id}:${reading.id}`
      if (reading.now.state !== 'value' || found.has(id)) continue
      const { value, unit } = formatReading(reading.now.value, reading.unit)
      found.set(id, {
        id,
        panelId: panel.id,
        level: state.level,
        label: labelOf(panel, target.described, reading),
        value: `${value} ${unit}`.trimEnd(),
        of: target.name,
      })
    }
  }

  const alarms = [...found.values()]
  return alarms.map(({ of, ...alarm }) => {
    const alike = alarms.some(({ id, label }) => id !== alarm.id && label === alarm.label)
    return alike && of ? { ...alarm, label: `${alarm.label}, ${of}` } : alarm
  })
}

/** The panel's title for the value it is about; the series' own name for one of
 *  several; and both for a part of the value the panel is about. */
function labelOf(panel: DashboardPanel, { description }: Described, reading: SeriesReading) {
  const { series } = description
  if (reading.headline || series.length === 1) return panelTitle(panel)
  const label = series.find(({ id }) => id === reading.id)?.label ?? reading.label
  return series.some(({ headline }) => headline) ? `${panelTitle(panel)} ${label}` : label
}

function targetOf(
  panel: DashboardPanel,
  { snapshot, chosen, source, statistic }: PageReadings,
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
      const subject = engineSubject(resolution, statistic, slo)
      return subject && { described: { description, subject }, id: subject.historyKey, name: subject.label }
    }
    case undefined:
      return null
  }
}
