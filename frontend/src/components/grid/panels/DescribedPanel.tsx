import { useMemo, type ReactNode } from 'react'
import { TrendPlot } from '@/components/charts/TrendPlot'
import { LatencyModeControl } from '@/components/engines/LatencyModeControl'
import { RetentionControl } from '@/components/engines/RetentionControl'
import { SloSettingsControl } from '@/components/engines/SloSettingsControl'
import { useConnectionLost } from '@/hooks/useConnectionLost'
import type { ElementSize } from '@/hooks/useElementSize'
import { useLatencyMode } from '@/hooks/useLatencyMode'
import { useLatestSnapshot, useMetricsStore } from '@/hooks/useMetricsStore'
import { useSloSettings } from '@/hooks/useSloSettings'
import {
  panelDescription,
  type EngineDescription,
  type GpuDescription,
  type HostDescription,
} from '@/lib/dashboard/descriptions'
import { isTrendForm, type ValueForm } from '@/lib/dashboard/forms'
import { excursions } from '@/lib/dashboard/limits'
import {
  partsWhole,
  readingsFor,
  resolveReadings,
  type Described,
  type SeriesReading,
} from '@/lib/dashboard/readings'
import { panelTitle, type DashboardPanel } from '@/lib/dashboard/schema'
import { contributesGroup, reportedMetricGroups } from '@/lib/engineMetrics'
import { engineDescription, engineModelLabel, goodputNotReportedMessage } from '@/lib/format'
import { engineKey } from '@/lib/identity'
import { ALL_ENGINES_KEY } from '@/lib/metricsHistoryStore'
import { CellsForm } from '../forms/CellsForm'
import { FigureForm } from '../forms/FigureForm'
import { GaugeForm } from '../forms/GaugeForm'
import { LevelForm } from '../forms/LevelForm'
import { TableForm } from '../forms/TableForm'
import { readingText, type ValueFormProps } from '../forms/figure'
import { usePanelHeader, usePanelSize, type PanelHeader } from '../panelFrame'
import type { PanelContentProps } from '../panelRegistry'
import { engineIdentity, engineLabel } from './engineLabel'
import { bodyBox, drawnForm } from './mode'
import { EnginePanelNotice, GpuPanelNotice, PanelNotice, WaitingNotice } from './PanelNotice'
import { TimedRequestsNote } from './TimedRequestsNote'
import {
  useEnginePanel,
  type EnginePanelNoticeState,
  type EnginePanelResolution,
} from './useEnginePanel'
import { useGpuPanel } from './useGpuPanel'

/**
 * Every panel that is drawn from a description: what it is bound to, read into
 * one list of series, in the form the operator chose or the type recommends.
 */
export function DescribedPanel({ panel }: PanelContentProps) {
  const description = panelDescription(panel.type)
  switch (description?.source) {
    case 'gpu':
      return <GpuReadings panel={panel} description={description} />
    case 'host':
      return <HostReadings panel={panel} description={description} />
    case 'engine':
      return <EngineReadings panel={panel} description={description} />
    case undefined:
      return null
  }
}

/** The part of the header that names what is read. */
type Source = Pick<PanelHeader, 'source' | 'sourceTitle' | 'logo' | 'warning' | 'actions'>

const NO_SOURCE: Source = { source: null }

/** A panel with nothing to draw still says what it is about. */
function Unfilled({ source, children }: { source: Source; children: ReactNode }) {
  usePanelHeader(source)
  return children
}

function GpuReadings({ panel, description }: { panel: DashboardPanel; description: GpuDescription }) {
  const resolution = useGpuPanel(panel)
  const described = useMemo(
    () => (resolution.status === 'resolved' ? { description, subject: resolution } : null),
    [resolution, description],
  )
  if (resolution.status !== 'resolved' || !described) {
    return (
      <Unfilled source={NO_SOURCE}>
        {resolution.status !== 'resolved' && <GpuPanelNotice resolution={resolution} />}
      </Unfilled>
    )
  }
  return (
    <Readings
      panel={panel}
      described={described}
      source={{ source: description.device?.(resolution) ?? null }}
    />
  )
}

function HostReadings({
  panel,
  description,
}: {
  panel: DashboardPanel
  description: HostDescription
}) {
  const snapshot = useLatestSnapshot()
  const described = useMemo(
    () => (snapshot ? { description, subject: snapshot } : null),
    [snapshot, description],
  )
  if (!described) {
    return (
      <Unfilled source={NO_SOURCE}>
        <WaitingNotice />
      </Unfilled>
    )
  }
  return (
    <Readings
      panel={panel}
      described={described}
      source={{ source: description.device?.(described.subject) ?? null }}
    />
  )
}

function EngineReadings({
  panel,
  description,
}: {
  panel: DashboardPanel
  description: EngineDescription
}) {
  const resolution = useEnginePanel(panel)
  const [statistic, setStatistic] = useLatencyMode()
  const engine = resolution.status === 'resolved' ? resolution.engine : null
  // Per model, so all models together are read at the defaults: there is no one
  // model whose stored objectives could caption a combined figure.
  const { thresholds, setThresholds, reset, isCustomized } = useSloSettings(
    engine && engineKey(engine),
    engine?.model?.name ?? null,
  )
  const described = useMemo(() => {
    if (resolution.status !== 'resolved' && resolution.status !== 'aggregate') return null
    return {
      description,
      subject: {
        metric: resolution.metric,
        reports: resolution.reports,
        historyKey:
          resolution.status === 'resolved' ? engineKey(resolution.engine) : ALL_ENGINES_KEY,
        statistic,
        slo: thresholds,
        label: engineLabel(resolution),
        aggregate: resolution.status === 'aggregate',
      },
    }
  }, [resolution, description, statistic, thresholds])

  const source = engineSource(resolution)
  if (!described || (resolution.status !== 'resolved' && resolution.status !== 'aggregate')) {
    return (
      <Unfilled source={source}>
        <EngineNotice
          resolution={resolution as EnginePanelNoticeState}
          goodput={panel.type === 'engine-slo-goodput'}
        />
      </Unfilled>
    )
  }

  const actions: Partial<Record<string, ReactNode>> = {
    'engine-latency': (
      <>
        <TimedRequestsNote engine={engine} />
        <LatencyModeControl mode={statistic} onModeChange={setStatistic} />
      </>
    ),
    'engine-slo-goodput': (
      <>
        <TimedRequestsNote engine={engine} />
        <SloSettingsControl
          thresholds={thresholds}
          isCustomized={isCustomized}
          disabled={engine === null || engine.model === null}
          onChange={setThresholds}
          onReset={reset}
        />
      </>
    ),
    'engine-requests': engine && engine.retained_since !== null && (
      <RetentionControl engine={engine} since={engine.retained_since} />
    ),
  }
  return (
    <Readings
      panel={panel}
      described={described}
      source={{ ...source, actions: actions[panel.type] }}
    />
  )
}

/** The model first, because that is what an operator thinks in; then the
 *  engine, where the host has more than one to tell apart. */
function engineSource(resolution: EnginePanelResolution): Source {
  if (resolution.status === 'resolved' || resolution.status === 'aggregate') {
    const { model, label, coverage, logo, modelWarning } = engineIdentity(resolution)
    const parts = [model, label, coverage].filter((part) => part !== null)
    if (parts.length > 0) {
      return {
        source: parts.join(', '),
        sourceTitle: [...parts, modelWarning].filter(Boolean).join(' — '),
        logo,
        warning: modelWarning,
      }
    }
  }
  if (!('engine' in resolution)) return NO_SOURCE
  return { source: engineModelLabel(resolution.engine) ?? engineDescription(resolution.engine) }
}

function EngineNotice({
  resolution,
  goodput,
}: {
  resolution: EnginePanelNoticeState
  goodput: boolean
}) {
  const snapshot = useLatestSnapshot()
  // An engine can report TTFT's p50 and p95 without the histogram goodput is
  // read off. Its groups' name, latency percentiles, would deny those two.
  if (goodput) {
    if (
      resolution.status === 'not-reported' &&
      reportedMetricGroups(resolution.engine).has('TtftPercentiles')
    ) {
      return (
        <PanelNotice state="Not reported">
          {goodputNotReportedMessage(resolution.engine)}
        </PanelNotice>
      )
    }
    if (
      resolution.status === 'not-reported-by-any' &&
      snapshot?.engines.some((engine) => contributesGroup(engine, 'TtftPercentiles'))
    ) {
      return <PanelNotice state="Not reported">{goodputNotReportedMessage(null)}</PanelNotice>
    }
  }
  return <EnginePanelNotice resolution={resolution} />
}

/** The box a panel is laid out for until it is measured. */
const UNMEASURED_PANEL: ElementSize = { width: 320, height: 240 }

const VALUE_FORMS: Record<ValueForm, (props: ValueFormProps) => ReactNode> = {
  figure: FigureForm,
  gauge: GaugeForm,
  level: LevelForm,
  cells: CellsForm,
  table: TableForm,
}

interface ReadingsProps {
  panel: DashboardPanel
  described: Described
  source: Source
}

function Readings({ panel, described, source }: ReadingsProps) {
  const readings = useMemo(() => resolveReadings(described, panel.series), [described, panel.series])
  const notice = noticeOf(described) ?? unreported(readings, source.source)
  return notice ? (
    <Unfilled source={source}>{notice}</Unfilled>
  ) : (
    <DrawnReadings panel={panel} described={described} source={source} readings={readings} />
  )
}

function DrawnReadings({
  panel,
  described,
  source,
  readings,
}: ReadingsProps & { readings: readonly SeriesReading[] }) {
  const store = useMetricsStore()
  const lost = useConnectionLost()
  const at = useLatestSnapshot()?.timestamp_ms
  const box = usePanelSize()
  const { description } = described

  // As far back as anything is kept, whatever the panel's window: how long a
  // value has been outside its limits does not depend on what is drawn.
  const outside = useMemo(
    () => (lost ? [] : excursions(readings, (key) => store.getChartData(key, '15m'))),
    [lost, readings, store],
  )

  const { form, figures, insteadOf, lacks } = drawnForm(panel.form, description, readings, box)
  const drawn = readingsFor(form, readings)
  const headed = figures === 'one' ? [spokesman(form, drawn, readings)] : drawn

  usePanelHeader({
    ...source,
    ...(form === 'heatmap' || form === 'cells'
      ? { source: `Busiest of ${drawn.length}`, detail: source.source }
      : { detail: headed.length === 1 ? headed[0].detail : null }),
    figures,
    readings: headed,
    keys: form === 'stacked' ? 'part' : 'line',
    several: figures !== 'one' && readings.length > 1,
    excursions: outside,
    at,
    form,
    insteadOf,
    lacks,
  })

  const panelBox = box.width > 0 && box.height > 0 ? box : UNMEASURED_PANEL
  const size = bodyBox(panelBox, figures)
  if (isTrendForm(form)) {
    return (
      <TrendPlot
        form={form}
        readings={readings}
        window={panel.window}
        size={size}
        whole={partsWhole(described)}
        bands={description.source === 'host' ? description.family?.bands : undefined}
        label={chartLabel(panel, headed)}
      />
    )
  }
  const Form = VALUE_FORMS[form]
  return (
    <Form
      readings={drawn}
      size={size}
      panel={panelBox}
      window={panel.window}
      outside={outside}
    />
  )
}

/** The reading the header has where it has one: the busiest of many alike, the
 *  sum of a stack, or the only one. */
function spokesman(
  form: string,
  drawn: readonly SeriesReading[],
  readings: readonly SeriesReading[],
): SeriesReading {
  if (form === 'stacked') return readings.find(({ headline }) => headline) ?? drawn[0]
  const value = ({ now }: SeriesReading) => (now.state === 'value' ? now.value : -Infinity)
  return drawn.reduce((most, reading) => (value(reading) > value(most) ? reading : most))
}

/** The type's own sentence in place of every form. */
function noticeOf({ description, subject }: Described): ReactNode {
  // The union pairs each description with its own subject.
  const notice = description.notice as
    | ((subject: Described['subject']) => string | null)
    | undefined
  const sentence = notice?.(subject)
  if (!sentence) return null
  // An engine's says why there are no drafts; hardware's, which sensor it lacks.
  const state = description.source === 'engine' ? 'No drafts' : 'Not reported'
  return <PanelNotice state={state}>{sentence}</PanelNotice>
}

/** The operator chose only series this source does not have. */
function unreported(readings: readonly SeriesReading[], source: string | null): ReactNode {
  if (!readings.every(({ now }) => now.state === 'not-reported')) return null
  const names = readings.map(({ label }) => label).join(', ')
  return (
    <PanelNotice state="Not reported">{`${source ?? 'This source'} does not report ${names}.`}</PanelNotice>
  )
}

/** "GPU Power, last 5 min, GPU Power 142 W". */
function chartLabel(panel: DashboardPanel, readings: readonly SeriesReading[]): string {
  const now = readings.map((reading) => {
    const { value, unit } = readingText(reading)
    return `${reading.label} ${value} ${unit}`.trim()
  })
  return [panelTitle(panel), `last ${parseInt(panel.window)} minutes`, ...now].join(', ')
}
