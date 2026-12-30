import { useMemo, useState, type ReactNode } from 'react'
import { DrawnSource } from '@/components/charts/frame'
import { TrendPlot } from '@/components/charts/TrendPlot'
import { LatencyModeControl } from '@/components/engines/LatencyModeControl'
import { RetentionControl } from '@/components/engines/RetentionControl'
import { SloSettingsControl } from '@/components/engines/SloSettingsControl'
import {
  ICON_CONTROL_PX,
  latencyModeControlWidth,
  retentionControlWidth,
} from '@/components/engines/controlWidths'
import { useColors } from '@/hooks/useColors'
import { useConnectionLost } from '@/hooks/useConnectionLost'
import type { ElementSize } from '@/hooks/useElementSize'
import { useEngineNames } from '@/hooks/useEngineNames'
import { useLatencyMode } from '@/hooks/useLatencyMode'
import { useLatestSnapshot, useMetricsStore } from '@/hooks/useMetricsStore'
import { useSite } from '@/hooks/useSite'
import { useSloSettings } from '@/hooks/useSloSettings'
import {
  panelDescription,
  type EngineDescription,
  type EngineSubject,
  type GpuDescription,
  type HostDescription,
} from '@/lib/dashboard/descriptions'
import { isTrendForm, type TrendForm, type ValueForm } from '@/lib/dashboard/forms'
import { excursions, missedTarget } from '@/lib/dashboard/limits'
import {
  hasServed,
  isUnread,
  partsWhole,
  readingsFor,
  resolveReadings,
  type Described,
  type SeriesReading,
} from '@/lib/dashboard/readings'
import { panelTitle, type DashboardPanel } from '@/lib/dashboard/schema'
import { contributesGroup, reportedMetricGroups } from '@/lib/engineMetrics'
import { NOT_REPORTED, goodputNotReportedMessage } from '@/lib/format'
import type { EngineNames } from '@/lib/engineNames'
import { engineKey } from '@/lib/identity'
import type { LatencyMode } from '@/lib/latencyMode'
import type { Reader } from '@/lib/site'
import type { EngineSnapshot, MetricsSnapshot } from '@/types/metrics'
import { CellsForm } from '../forms/CellsForm'
import { CountsLine } from '../forms/CountsLine'
import { FigureForm } from '../forms/FigureForm'
import { countsInFull, lacksFullTotal, valuesInFull } from '../forms/fullTotals'
import { GaugeForm } from '../forms/GaugeForm'
import { LevelForm } from '../forms/LevelForm'
import { TableForm } from '../forms/TableForm'
import { readingText, type ValueFormProps } from '../forms/figure'
import { usePanelHeader, usePanelSize, type PanelHeader } from '../panelFrame'
import type { PanelContentProps } from '../panelRegistry'
import { engineSource } from './engineLabel'
import { COUNTS_PX, bodyBox, drawnForm } from './mode'
import { EnginePanelNotice, GpuPanelNotice, PanelNotice, WaitingNotice } from './PanelNotice'
import { timedRequests } from './timedRequests'
import {
  engineSubject,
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
type Source = Pick<PanelHeader, 'source' | 'sourceTitle' | 'logo' | 'warning' | 'actions' | 'actionsWidth'>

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
  const slo = useSloSettings(engine && engineKey(engine), engine?.model?.name ?? null)
  const { thresholds } = slo
  const { width } = usePanelSize()
  const snapshot = useLatestSnapshot()
  const multiEngine = (snapshot?.engines.length ?? 0) > 1
  const names = useEngineNames()
  const adornment = ADORNMENTS[panel.type]
  const described = useMemo(() => {
    const subject = engineSubject(resolution, statistic, thresholds, names.name)
    return subject && { description, subject }
  }, [resolution, description, statistic, thresholds, names])

  const { reader } = useSite()
  const source = sourceOf(resolution, multiEngine, adornment?.timed === true, names, reader)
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

  const compact = width > 0 && width < COMPACT_CONTROLS_BELOW_PX
  return (
    <Readings
      panel={panel}
      described={described}
      source={{
        ...source,
        actions: adornment?.actions?.({ engine, slo, statistic, setStatistic, compact }),
        actionsWidth: adornment?.width?.({ engine, compact, now: snapshot?.timestamp_ms ?? 0 }),
      }}
      note={adornment?.note}
    />
  )
}

/** Under this panel width a control is as small as it goes. */
const COMPACT_CONTROLS_BELOW_PX = 300

interface ActionProps {
  /** Null for all models together. */
  engine: EngineSnapshot | null
  slo: ReturnType<typeof useSloSettings>
  statistic: LatencyMode
  setStatistic: (next: LatencyMode) => void
  compact: boolean
}

/** What an engine panel has beside its readings. */
interface Adornment {
  /** Its controls, in the header. */
  actions?: (props: ActionProps) => ReactNode
  /** The width of those in px. */
  width?: (props: Pick<ActionProps, 'engine' | 'compact'> & { now: number }) => number
  /** A sentence under its form, given what that draws. Null while there is
   *  nothing to explain. */
  note?: (snapshot: MetricsSnapshot, drawn: readonly SeriesReading[]) => string | null
  /** Its figures leave out the requests the engine did not time. */
  timed?: true
}

const ADORNMENTS: Partial<Record<string, Adornment>> = {
  'engine-latency': {
    timed: true,
    actions: ({ statistic, setStatistic }) => (
      <LatencyModeControl mode={statistic} onModeChange={setStatistic} />
    ),
    width: latencyModeControlWidth,
  },
  'engine-slo-goodput': {
    timed: true,
    actions: ({ engine, slo }) => (
      <SloSettingsControl
        thresholds={slo.thresholds}
        isCustomized={slo.isCustomized}
        disabled={engine === null || engine.model === null}
        onChange={slo.setThresholds}
        onReset={slo.reset}
      />
    ),
    width: () => ICON_CONTROL_PX,
  },
  'engine-requests': {
    actions: ({ engine, compact }) =>
      engine &&
      engine.retained_since !== null && (
        <RetentionControl engine={engine} since={engine.retained_since} compact={compact} />
      ),
    width: ({ engine, compact, now }) =>
      engine?.retained_since == null
        ? 0
        : retentionControlWidth(engine.retained_since, now, compact),
  },
  'engine-experts': {
    note: ({ memory }, drawn) =>
      memory.is_unified &&
      ['gpu-cache', 'host-ram'].every((id) => drawn.some((reading) => reading.id === id))
        ? 'Unified memory: GPU cache and host RAM are separate parts of one pool.'
        : null,
  },
}

/** Whose numbers a panel shows, or would. */
function sourceOf(
  resolution: EnginePanelResolution,
  multiEngine: boolean,
  timed: boolean,
  names: EngineNames,
  reader: Reader,
): Source {
  if (resolution.status === 'aggregate') return engineSource(resolution, names, reader)
  if (!('engine' in resolution)) return NO_SOURCE
  const { engine } = resolution
  const source = engineSource({ status: 'resolved', engine, multiEngine }, names, reader)
  const partly = timed && resolution.status === 'resolved' ? timedRequests(engine) : null
  return partly
    ? {
        ...source,
        // First, or a narrow header cuts off what the figures leave out.
        source: `${partly.note}, ${source.source}`,
        sourceTitle: `${source.sourceTitle ?? source.source}. ${partly.why}`,
      }
    : source
}

function EngineNotice({
  resolution,
  goodput,
}: {
  resolution: EnginePanelNoticeState
  goodput: boolean
}) {
  const snapshot = useLatestSnapshot()
  const { name } = useEngineNames()
  // An engine can report TTFT's p50 and p95 without the histogram goodput is
  // read off. Its groups' name, latency percentiles, would deny those two.
  if (goodput) {
    if (
      resolution.status === 'not-reported' &&
      reportedMetricGroups(resolution.engine).has('TtftPercentiles')
    ) {
      return (
        <PanelNotice state="Not reported">
          {goodputNotReportedMessage(name(resolution.engine))}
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
  note?: Adornment['note']
}

function Readings({ panel, described, source, note }: ReadingsProps) {
  const { colors } = useColors()
  const readings = useMemo(
    () => resolveReadings(described, panel, colors),
    [described, panel, colors],
  )
  const notice =
    noticeOf(described) ??
    // The memory panel's source is a size, which cannot be what reports.
    unreported(readings, described.description.source === 'host' ? 'This host' : source.source)
  return notice ? (
    <Unfilled source={source}>{notice}</Unfilled>
  ) : (
    <DrawnReadings panel={panel} described={described} source={source} note={note} readings={readings} />
  )
}

function DrawnReadings({
  panel,
  described,
  source,
  note,
  readings,
}: ReadingsProps & { readings: readonly SeriesReading[] }) {
  const store = useMetricsStore()
  const lost = useConnectionLost()
  const snapshot = useLatestSnapshot()
  const box = usePanelSize()
  const { description } = described

  // As far back as anything is kept, whatever the panel's window: how long a
  // value has been outside its limits does not depend on what is drawn.
  const outside = useMemo(
    () => (lost ? [] : excursions(readings, (key) => store.getChartData(key, '15m'))),
    [lost, readings, store],
  )

  const { form, density, figures, headed, figure, insteadOf, lacks, crowd, counts } = drawnForm(
    panelTitle(panel),
    panel.form,
    description,
    readings,
    box,
    source.actionsWidth,
  )
  const drawn = readingsFor(form, readings)
  // Once it has read anything it keeps its form, or an engine going quiet would
  // turn its panel into a sentence. Not every series has a history to tell.
  const target = 'historyKey' in described.subject ? described.subject.historyKey : ''
  const [read, setRead] = useState<string | null>(null)
  if (read !== target && !isUnread(readings)) setRead(target)
  const unread =
    isUnread(readings) &&
    read !== target &&
    !readings.some(({ history }) => history && store.seriesVersion(history) > 0)

  const panelBox = box.width > 0 && box.height > 0 ? box : UNMEASURED_PANEL
  const body = bodyBox(panelBox, figures, figure, headed.length)
  const sentence =
    note && snapshot && panelBox.width >= NOTE_FROM.width && panelBox.height >= NOTE_FROM.height
      ? note(snapshot, drawn)
      : null
  const size = {
    width: body.width,
    height: body.height - (counts.length > 0 ? COUNTS_PX : 0) - (sentence ? NOTE_PX : 0),
  }
  const inFull = !panel.shortenTotals
  const values = inFull ? valuesInFull(form, { readings: drawn, size, panel: panelBox }) : drawn
  const under = unread
    ? readings.filter(({ now }) => density !== 'small' && now.state === 'value' && now.value > 0)
    : counts
  const totals = inFull ? countsInFull(under, size.width) : under

  usePanelHeader({
    ...source,
    ...(form === 'heatmap' || form === 'cells'
      ? { source: [`Busiest of ${drawn.length}`, source.source].filter(Boolean).join(', ') }
      : { detail: headed.length === 1 ? headed[0].detail : null }),
    verdict: missedTarget(drawn),
    figures: unread ? 'none' : figures,
    readings: headed,
    keys: form === 'stacked' ? 'part' : 'line',
    several: figures !== 'one' && readings.length > 1,
    excursions: outside,
    at: snapshot?.timestamp_ms,
    form,
    insteadOf,
    lacks,
    crowd,
    totalsLackRoom: inFull && !unread && lacksFullTotal(readings, [...values, ...totals]),
  })

  // Only an engine's reading can be one to come.
  if (unread) {
    return (
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1">{unreadNotice(described.subject as EngineSubject)}</div>
        {totals.length > 0 && <CountsLine readings={totals} outside={outside} />}
      </div>
    )
  }

  const Form = isTrendForm(form) ? null : VALUE_FORMS[form]
  return (
    <div className="flex h-full flex-col">
      <div style={{ height: size.height }}>
        <DrawnSource value={target}>
          {Form ? (
            <Form
              readings={values}
              size={size}
              panel={panelBox}
              window={panel.window}
              outside={outside}
            />
          ) : (
            <TrendPlot
              form={form as TrendForm}
              readings={readings}
              window={panel.window}
              size={size}
              whole={partsWhole(described)}
              bands={description.source === 'host' ? description.family?.bands : undefined}
              label={chartLabel(panel, headed)}
              // The rows over a narrow plot have them, beside their keys.
              named={figures !== 'rows'}
            />
          )}
        </DrawnSource>
      </div>
      {totals.length > 0 && <CountsLine readings={totals} outside={outside} />}
      {sentence && (
        <p className="pt-2 text-xs text-ink-2" style={{ height: NOTE_PX }}>
          {sentence}
        </p>
      )}
    </div>
  )
}

/** Two lines under the form, in a panel that can spare them. */
const NOTE_PX = 40
const NOTE_FROM = { width: 240, height: 240 }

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
  const words = new Set(readings.map((reading) => readingText(reading).value))
  const [state] = words.size === 1 ? words : [NOT_REPORTED]
  return (
    <PanelNotice state={state[0].toUpperCase() + state.slice(1)}>{`${source ?? 'This source'} does not report ${names}.`}</PanelNotice>
  )
}

/** What an engine panel waits for. Never that there were no requests: the totals
 *  leave out those of the warmup, and those before the dashboard began to watch. */
function unreadNotice({ metric }: EngineSubject): ReactNode {
  return (
    <PanelNotice state={hasServed(metric) ? 'No reading now' : 'No reading yet'}>
      {metric('warming_up')
        ? 'The dashboard leaves out warmup requests. Figures appear after them.'
        : 'Figures appear with the next request.'}
    </PanelNotice>
  )
}

/** "GPU power, last 5 min, GPU power 142 W". */
function chartLabel(panel: DashboardPanel, readings: readonly SeriesReading[]): string {
  const now = readings.map((reading) => {
    const { value, unit } = readingText(reading)
    return `${reading.label} ${value} ${unit}`.trim()
  })
  return [panelTitle(panel), `last ${parseInt(panel.window)} minutes`, ...now].join(', ')
}
