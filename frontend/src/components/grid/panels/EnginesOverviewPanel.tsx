import { TrendPlot } from '@/components/charts/TrendPlot'
import { useColors } from '@/hooks/useColors'
import { useEngineNames } from '@/hooks/useEngineNames'
import { useLatestSnapshot, useMetricsStore } from '@/hooks/useMetricsStore'
import { chosenColor, type ColorChoice } from '@/lib/dashboard/colors'
import { hasServed, type SeriesReading } from '@/lib/dashboard/readings'
import { aggregateEngines } from '@/lib/engineAggregate'
import { contributesGroup, reportedMetricGroups, reportsMetrics } from '@/lib/engineMetrics'
import { NOT_REPORTED, engineModelLabel, formatReading, noReading } from '@/lib/format'
import { engineKey } from '@/lib/identity'
import { ALL_ENGINES_KEY, engineSeries } from '@/lib/metricsHistoryStore'
import { engineProviderLogo } from '@/lib/providerLogo'
import type { EngineSnapshot, MetricGroup } from '@/types/metrics'
import { longestText } from '../forms/figure'
import { Words } from '../forms/Value'
import { usePanelHeader, usePanelSize } from '../panelFrame'
import { EngineMark, ProviderMark } from './engineIdentity'
import { TABLE_HEAD_PX, TABLE_ROW_PX, bodyBox, panelDensity } from './mode'
import { NoEngineNotice, WaitingNotice } from './PanelNotice'
import { PanelTable, type Column } from './PanelTable'
import type { PanelContentProps } from '../panelRegistry'

/** A figure, null for one that is still to come, undefined for one that is not
 *  reported. */
type Figures = Record<(typeof FIGURES)[number]['field'], number | null | undefined>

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
  /** It has answered requests. */
  served: boolean
}

/** Below this the chart would be a strip, and the rows need the room more. */
const CHART_MIN_PX = 110
/** The line that says what the chart is of, and the space over it. */
const CAPTION_PX = 26
/** Below this panel width a row has no room for a model's name beside a value. */
const BESIDE_FROM_PX = 240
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
  const store = useMetricsStore()
  const { colors } = useColors()
  const { name } = useEngineNames()
  const size = usePanelSize()
  const engines = snapshot?.engines ?? []
  const running = engines.filter(({ status }) => status.type === 'Running').length
  usePanelHeader(engines.length > 0 ? { source: `${running} of ${engines.length} running` } : null)

  if (!snapshot) return <WaitingNotice />
  if (engines.length === 0) return <NoEngineNotice />

  const rows: Row[] = engines.map((engine) => ({
    engine,
    figures: figuresOf([engine], (field) => engine.metrics?.[field]),
    served: hasServed((total) => engine.metrics?.[total]),
  }))
  // What they do between them, first, so it is in view however many there are.
  const summed = aggregateEngines(engines)
  const together = figuresOf(engines, (field) => summed[field])
  if (engines.length > 1) {
    rows.unshift({
      engine: null,
      figures: together,
      served: hasServed((total) => summed[total]),
    })
  }

  const { width, height } = bodyBox(size, 'none')
  const narrow = size.width > 0 && size.width < BESIDE_FROM_PX
  const listed = TABLE_HEAD_PX + rows.length * TABLE_ROW_PX[panelDensity(size)]
  const room = height - listed - CAPTION_PX
  const decode = decodeOf(
    together,
    chosenColor(colors, { type: 'engine-decode-throughput' }, 'live'),
  )
  // Its place is there before the first reading, or that would move the table.
  const charted =
    (height === 0 || (!narrow && room >= CHART_MIN_PX)) &&
    (engines.some(reportsThroughput) || store.seriesVersion(decode.history!) > 0)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={charted ? 'shrink-0' : 'min-h-0 flex-1'}>
        <PanelTable
          label="Engines"
          columns={narrow ? NARROW_COLUMNS : COLUMNS}
          rows={rows}
          rowKey={({ engine }) => (engine ? engineKey(engine) : ALL_ENGINES_KEY)}
          rowTitle={({ engine }) =>
            engine
              ? [engineModelLabel(engine), name(engine)].filter(Boolean).join(', ')
              : undefined
          }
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
            readings={[decode]}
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

/** Whatever the engine is doing now. */
const reportsThroughput = (engine: EngineSnapshot) =>
  reportsMetrics(engine) && reportedMetricGroups(engine).has('Throughput')

/** Decode throughput as the store summed it when each snapshot came in: only the
 *  engines reporting in that snapshot enter it, and a point once charted never
 *  changes when an engine later leaves or falls silent. */
function decodeOf({ tokens_per_sec }: Figures, color: ColorChoice): SeriesReading {
  return {
    id: 'decode',
    label: 'Decode',
    unit: 'tokens-per-sec',
    now: tokens_per_sec == null ? { state: 'pending' } : { state: 'value', value: tokens_per_sec },
    max: null,
    history: engineSeries('tps', ALL_ENGINES_KEY),
    charted: true,
    limits: null,
    targets: [],
    detail: null,
    awaited: true,
    quiet: false,
    headline: false,
    part: false,
    color,
  }
}

const COLUMNS: Column<Row>[] = [
  { head: 'Engine', cell: ({ engine }) => <Name engine={engine} />, fill: true },
  ...FIGURES.map(({ field, unit, ...column }): Column<Row> => {
    // The head says any other unit.
    const written = (text: { value: string; unit: string }) =>
      unit === 'ms' ? `${text.value} ${text.unit}` : text.value
    return {
      ...column,
      numeric: true,
      longest: written(longestText({ unit, max: null, charted: true })),
      awaited: true,
      cell: ({ engine, figures, served }) => {
        const value = figures[field]
        if (value == null) return <Words>{missing(value, served)}</Words>
        const text = written(formatReading(value, unit))
        return engine ? text : <b>{text}</b>
      },
    }
  }),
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
            {row.engine ? <ModelOrEngine engine={row.engine} /> : 'All'}
          </p>
          <div className="flex h-5 items-center">
            {note ? (
              <p>{note}</p>
            ) : decode == null ? (
              <Words>{missing(decode, row.served)}</Words>
            ) : (
              <b className="text-sm">{formatReading(decode, 'tokens-per-sec').value}</b>
            )}
          </div>
        </div>
      )
    },
  },
]

/** The model, or the engine while it has none to name. */
function ModelOrEngine({ engine }: { engine: EngineSnapshot }) {
  const { name } = useEngineNames()
  return engineModelLabel(engine) ?? name(engine)
}

/** The model first, because that is what an operator thinks in. */
function Name({ engine }: { engine: EngineSnapshot | null }) {
  const { width } = usePanelSize()
  const { name } = useEngineNames()
  if (!engine) return <b>All engines</b>
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <ProviderMark
        logo={engineProviderLogo(engine)}
        fallback={<EngineMark type={engine.engine_type} />}
      />
      <span className="truncate">
        <ModelOrEngine engine={engine} />
      </span>
      {engineModelLabel(engine) && (width === 0 || width >= ENDPOINT_FROM_PX) && (
        <span className="truncate text-xs text-ink-2">{name(engine)}</span>
      )}
    </span>
  )
}

const missing = (figure: null | undefined, served: boolean) =>
  figure === null ? noReading(served) : NOT_REPORTED

/** Says once that an engine has no figures to show, and why when it is not
 *  running. */
function rowNote({ engine, figures, served }: Row): string | null {
  if (engine && engine.status.type !== 'Running') return engine.status.type
  const values = Object.values(figures)
  if (values.some((value) => typeof value === 'number')) return null
  if (!values.includes(null)) return 'Not reported'
  return served ? 'No reading now' : 'No reading yet'
}

/** An engine that refuses the dashboard still carries its last good readings,
 *  which are not what it is doing now. */
function figuresOf(
  engines: readonly EngineSnapshot[],
  read: (field: keyof Figures) => number | null | undefined,
): Figures {
  return Object.fromEntries(
    FIGURES.map(({ field, group }) => [
      field,
      engines.some((engine) => contributesGroup(engine, group)) ? (read(field) ?? null) : undefined,
    ]),
  ) as Figures
}
