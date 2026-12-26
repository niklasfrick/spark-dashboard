import { TrendPlot } from '@/components/charts/TrendPlot'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { aggregateEngines } from '@/lib/engineAggregate'
import { contributesGroup } from '@/lib/engineMetrics'
import { engineDescription, engineModelLabel, formatReading } from '@/lib/format'
import { engineKey } from '@/lib/identity'
import { ALL_ENGINES_KEY, engineSeries } from '@/lib/metricsHistoryStore'
import { engineProviderLogo } from '@/lib/providerLogo'
import type { EngineSnapshot, MetricGroup } from '@/types/metrics'
import { NotReported } from '../forms/Value'
import { usePanelHeader, usePanelSize } from '../panelFrame'
import { ProviderMark } from './engineIdentity'
import { NARROW_PX, TABLE_HEAD_PX, TABLE_ROW_PX, bodyBox, panelDensity } from './mode'
import { NoEngineNotice, WaitingNotice } from './PanelNotice'
import { PanelTable, type Column } from './PanelTable'
import type { PanelContentProps } from '../panelRegistry'

type Figures = Record<(typeof FIGURES)[number]['field'], number | null>

/** What is said of each engine, and from which panel width. */
const FIGURES = [
  { head: 'Decode tok/s', field: 'tokens_per_sec', group: 'Throughput', unit: 'tokens-per-sec' },
  { head: 'Active', field: 'active_requests', group: 'ActiveRequests', unit: 'count', from: 340 },
  { head: 'Queued', field: 'queued_requests', group: 'ActiveRequests', unit: 'count', from: 420 },
  { head: 'First token', field: 'ttft_ms', group: 'TtftMean', unit: 'ms', from: 520 },
  { head: 'End to end', field: 'e2e_latency_ms', group: 'E2eMean', unit: 'ms', from: 620 },
  {
    head: 'Prefill tok/s',
    field: 'prompt_tokens_per_sec',
    group: 'Throughput',
    unit: 'tokens-per-sec',
    from: 820,
  },
] as const satisfies ReadonlyArray<{
  head: string
  field: string
  group: MetricGroup
  unit: 'tokens-per-sec' | 'count' | 'ms'
  from?: number
}>

/** One engine, or null for all of them together. */
interface Row {
  engine: EngineSnapshot | null
  figures: Figures
}

/** Below this the chart would be a strip, and the rows need the room more. */
const CHART_MIN_PX = 110
/** The line that says what the chart is of, and the space over it. */
const CAPTION_PX = 26
/** Below this panel width a row has no room for the endpoint beside the model. */
const ENDPOINT_FROM_PX = 720

/**
 * Every engine on the host at once: how many are running, what they are
 * serving between them, and the totals across all of them.
 *
 * The one engine panel that binds to nothing — it is about the host, not about
 * a target — which is also why it is the panel an operator running several
 * models puts at the top of a page and then reads the per-engine panels under.
 *
 * Aggregation semantics are per field and live in `lib/engineAggregate`:
 * throughput and counts sum, because concurrent workers compose additively;
 * latencies are weighted means — by requests, or by generated tokens for the
 * inter-token latency; cache percentages are simple means,
 * since each engine has its own KV pool and summing them would be nonsense.
 */
export function EnginesOverviewPanel({ panel }: PanelContentProps) {
  const snapshot = useLatestSnapshot()
  const size = usePanelSize()
  const engines = snapshot?.engines ?? []
  const running = engines.filter(({ status }) => status.type === 'Running').length
  usePanelHeader(engines.length > 0 ? { source: `${running} of ${engines.length} running` } : null)

  if (!snapshot) return <WaitingNotice />
  if (engines.length === 0) return <NoEngineNotice />

  const rows: Row[] = engines.map((engine) => ({ engine, figures: figuresOf(engine) }))
  // What they do between them, first, so it is in view however many there are.
  const together = aggregateEngines(engines)
  if (engines.length > 1) rows.unshift({ engine: null, figures: together })

  const { width, height } = bodyBox(size, 'none')
  const narrow = size.width > 0 && size.width < NARROW_PX
  const listed = TABLE_HEAD_PX + rows.length * TABLE_ROW_PX[panelDensity(size)]
  const room = height - listed - CAPTION_PX
  const charted = height === 0 || (!narrow && room >= CHART_MIN_PX)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={charted ? 'shrink-0' : 'min-h-0 flex-1'}>
        <PanelTable
          label="Engines"
          columns={narrow ? NARROW_COLUMNS : COLUMNS}
          rows={rows}
          rowKey={({ engine }) => (engine ? engineKey(engine) : ALL_ENGINES_KEY)}
          rowTitle={({ engine }) => (engine ? engineDescription(engine) : undefined)}
          rowNote={narrow ? undefined : rowNote}
        />
      </div>
      {charted && (
        <>
          <p className="flex items-end pb-1 text-xs text-ink-2" style={{ height: CAPTION_PX }}>
            Decode throughput, all engines
          </p>
          <TrendPlot
            form="area"
            readings={[decodeOf(together)]}
            window={panel.window}
            size={{ width, height: Math.max(0, room) }}
            whole={null}
            label={`Decode throughput of all engines, last ${parseInt(panel.window)} minutes`}
          />
        </>
      )}
    </div>
  )
}

/** Decode throughput as the store summed it when each snapshot came in: only the
 *  engines reporting in that snapshot enter it, and a point once charted never
 *  changes when an engine later leaves or falls silent. */
function decodeOf({ tokens_per_sec }: Figures): SeriesReading {
  return {
    id: 'decode',
    label: 'Decode',
    unit: 'tokens-per-sec',
    now: tokens_per_sec === null ? { state: 'pending' } : { state: 'value', value: tokens_per_sec },
    max: null,
    history: engineSeries('tps', ALL_ENGINES_KEY),
    charted: true,
    limits: null,
    targets: [],
    detail: null,
    headline: false,
    part: false,
    slot: 0,
  }
}

const COLUMNS: Column<Row>[] = [
  { head: 'Engine', cell: ({ engine }) => <Name engine={engine} />, fill: true },
  ...FIGURES.map(
    ({ field, unit, ...column }): Column<Row> => ({
      ...column,
      numeric: true,
      cell: ({ engine, figures }) => {
        const value = figures[field]
        if (value === null) return <NotReported />
        const reading = formatReading(value, unit)
        const text = unit === 'ms' ? `${reading.value} ${reading.unit}` : reading.value
        return engine ? text : <b>{text}</b>
      },
    }),
  ),
]

/** One column in a panel too narrow for two: a name cut to a letter names
 *  nothing, so it takes as many lines as it needs and the value goes under it. */
const NARROW_COLUMNS: Column<Row>[] = [
  {
    head: 'Engine and decode tok/s',
    fill: true,
    cell: (row) => {
      const note = rowNote(row)
      const decode = row.figures.tokens_per_sec
      return (
        <div className="py-1 text-xs wrap-anywhere whitespace-normal">
          <p className="line-clamp-3 text-ink-2">
            {row.engine ? (engineModelLabel(row.engine) ?? engineDescription(row.engine)) : 'All'}
          </p>
          {note ? (
            <p>{note}</p>
          ) : decode === null ? (
            <NotReported />
          ) : (
            <b className="text-sm">{formatReading(decode, 'tokens-per-sec').value}</b>
          )}
        </div>
      )
    },
  },
]

/** The model first, because that is what an operator thinks in. */
function Name({ engine }: { engine: EngineSnapshot | null }) {
  const { width } = usePanelSize()
  if (!engine) return <b>All engines</b>
  const logo = engineProviderLogo(engine)
  const model = engineModelLabel(engine)
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {logo && <ProviderMark logo={logo} />}
      <span className="truncate">{model ?? engineDescription(engine)}</span>
      {model && (width === 0 || width >= ENDPOINT_FROM_PX) && (
        <span className="truncate text-xs text-ink-2">{engineDescription(engine)}</span>
      )}
    </span>
  )
}

/** Says once that an engine has no figures to show, and why when it is not
 *  running. */
function rowNote({ engine, figures }: Row): string | null {
  if (engine && engine.status.type !== 'Running') return engine.status.type
  return Object.values(figures).every((value) => value === null) ? 'Not reported' : null
}

/** An engine that refuses the dashboard still carries its last good readings,
 *  which are not what it is doing now. */
function figuresOf(engine: EngineSnapshot): Figures {
  return Object.fromEntries(
    FIGURES.map(({ field, group }) => [
      field,
      contributesGroup(engine, group) ? (engine.metrics?.[field] ?? null) : null,
    ]),
  ) as Figures
}
