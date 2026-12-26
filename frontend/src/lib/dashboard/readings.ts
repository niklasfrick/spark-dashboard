/**
 * A panel's series read off its target: the one shape every form draws, whether
 * the panel shows a GPU, the host, an engine or every engine at once.
 *
 * Nothing below this module knows about metric groups, latency statistics or
 * where a history is kept.
 */

import { metricGroupOf } from '@/lib/engineMetrics'
import { gpuIndexOf } from '@/lib/identity'
import {
  LATENCY_GROUPS,
  LATENCY_SERIES,
  pickLatencyValue,
  reportedLatencyStatistics,
  shownLatencyStatistic,
  type LatencyDimension,
} from '@/lib/latencyMode'
import { engineSeries, gpuSeries } from '@/lib/metricsHistoryStore'
import {
  combinedGoodput,
  formatSloThreshold,
  recomputeGoodputPct,
  type SloThresholds,
} from '@/lib/slo'
import type { EngineMetrics, MetricsSnapshot } from '@/types/metrics'
import type {
  EngineDescription,
  EngineSeries,
  EngineSubject,
  GpuDescription,
  GpuSubject,
  HardwareSeries,
  HostDescription,
  PanelDescription,
  SeriesFamily,
  Unit,
} from './descriptions'
import { hasHistory, type PanelForm } from './forms'
import type { Limits } from './limits'

/** A series' current value, with the two ways of having none kept apart. */
export type Reading =
  | { state: 'value'; value: number }
  /** Reported, nothing yet. Reads "--". */
  | { state: 'pending' }
  /** The source never gives it. Reads "not reported", never a zero or a dash
   *  (ADR-0004). */
  | { state: 'not-reported' }

/** One series as a form draws it. */
export interface SeriesReading {
  id: string
  label: string
  unit: Unit
  now: Reading
  /** Full scale on this target. Null when it has none here. */
  max: number | null
  /** The store's series key. Null for a current-value-only series and for one
   *  not reported. */
  history: string | null
  /** The series is one a trend draws, whether or not this target reports it. */
  charted: boolean
  /** What the value is judged by, in its own unit. Null when nothing does. */
  limits: Limits | null
  /** What a retained value is meant to reach, lowest first. */
  targets: readonly number[]
  detail: string | null
  /** The sum of the parts: it gives a stack its header value and its limits. */
  headline: boolean
  /** One of the description's additive parts. */
  part: boolean
  /** Its position in the description: the colour slot, which hiding a
   *  neighbour does not move. */
  slot: number
}

/** A description and what it is read off. */
export type Described =
  | { description: GpuDescription; subject: GpuSubject }
  | { description: HostDescription; subject: MetricsSnapshot }
  | { description: EngineDescription; subject: EngineSubject }

/**
 * The shown series, read off the target. `selection` is the panel's own
 * (`shownSeries`).
 *
 * A series that is quiet at zero is left out of a panel that has others to
 * show. On its own it stays, since an empty panel would say nothing at all.
 */
export function resolveReadings(
  described: Described,
  selection: readonly string[],
): SeriesReading[] {
  if (readsFrom(described, 'host') && described.description.family) {
    return familyReadings(described.description.family, described.subject)
  }

  const { series, parts } = described.description
  const measured = measure(described)
  const shown = series
    .map((traits, slot): SeriesReading => ({
      id: traits.id,
      label: traits.label,
      unit: traits.unit,
      charted: hasHistory(traits),
      headline: traits.id === parts?.of,
      part: parts?.series.includes(traits.id) ?? false,
      slot,
      ...measured[slot],
    }))
    .filter(({ id }) => selection.includes(id))
  const loud = shown.filter(({ slot, now }) => !series[slot].quietAtZero || !isQuiet(now))

  return loud.length > 0 ? loud : shown
}

/** The whole the parts are read against, when the description declares one and
 *  the target has it. */
export function partsWhole({ description, subject }: Described): number | null {
  // The union pairs each description with its own subject, which the two read
  // apart no longer say.
  const whole = description.parts?.whole as
    | ((subject: Described['subject']) => number | null)
    | undefined
  return fullScale(whole?.(subject))
}

/** The readings a form draws, of those the panel shows: a trend what has a
 *  history, a gauge or a level what has a full scale. */
export function readingsFor(
  form: PanelForm,
  readings: readonly SeriesReading[],
): readonly SeriesReading[] {
  switch (form) {
    case 'figure':
    case 'table':
    case 'cells':
      return readings
    case 'gauge':
    case 'level':
      return readings.filter(({ max }) => max !== null)
    case 'line':
    case 'area':
    case 'columns':
    case 'heatmap':
      return readings.filter(({ charted }) => charted)
    case 'stacked':
      return readings.filter(({ charted, part }) => charted && part)
  }
}

/** Whether a trend draws these readings over each other in one plot: up to three
 *  of one unit, none judged by limits, so one scale and one ground serve them
 *  all. Otherwise each has a row of its own, and so has each of several columns,
 *  which side by side would be too thin to read. */
export function overlaid(
  form: PanelForm,
  plotted: readonly { unit: Unit; limits?: unknown }[],
): boolean {
  if (plotted.length <= 1) return true
  return (
    form !== 'columns' &&
    plotted.length <= 3 &&
    plotted.every(({ unit, limits }) => unit === plotted[0].unit && !limits)
  )
}

/** What a target says about one series, over what its description declares. */
interface Measured extends Pick<SeriesReading, 'now' | 'max' | 'limits' | 'targets' | 'history' | 'detail'> {
  /** In place of the declared label, when the value changes what it says. */
  label?: string
}

const NOT_REPORTED = { state: 'not-reported' } as const

function measure(described: Described): Measured[] {
  if (readsFrom(described, 'gpu')) {
    const { description, subject } = described
    const index = gpuIndexOf(subject.gpu)
    return description.series.map((series) =>
      measureHardware(series, subject, (name) => gpuSeries(name, index, subject.multiGpu)),
    )
  }
  if (readsFrom(described, 'host')) {
    const { description, subject } = described
    return description.series.map((series) => measureHardware(series, subject, (key) => key))
  }
  const { description, subject } = described
  return description.series.map((series) => measureEngine(series, subject))
}

function measureHardware<S, H extends string>(
  series: HardwareSeries<S, H>,
  subject: S,
  historyKey: (name: H) => string,
): Measured {
  const value = series.read(subject)
  return {
    now: value === null ? NOT_REPORTED : { state: 'value', value },
    max: fullScale(typeof series.max === 'function' ? series.max(subject) : series.max),
    limits: (typeof series.limits === 'function' ? series.limits(subject) : series.limits) ?? null,
    targets: [],
    history: value === null || !series.history ? null : historyKey(series.history),
    detail: series.detail?.(subject) ?? null,
  }
}

function measureEngine(series: EngineSeries, subject: EngineSubject): Measured {
  const { max } = series
  return {
    max: fullScale(typeof max === 'string' ? subject.metric(max) : max),
    limits: series.limits ?? null,
    targets: series.targets ?? [],
    detail: series.detail?.(subject) ?? null,
    ...measureSource(series, subject),
  }
}

function measureSource(
  { source, label }: EngineSeries,
  { metric, reports, historyKey, statistic, slo }: EngineSubject,
): Pick<Measured, 'now' | 'history' | 'label'> {
  if ('field' in source) {
    if (!reports(metricGroupOf(source.field))) return { now: NOT_REPORTED, history: null }
    return {
      now: valueOrPending(metric(source.field)),
      history: source.history ? engineSeries(source.history, historyKey) : null,
    }
  }

  if ('latency' in source) {
    const { latency } = source
    const reported = reportedLatencyStatistics(latency, reports)
    const shown = shownLatencyStatistic(statistic, reported)
    const statisticShown = shown ?? statistic
    const named = `${label} ${statisticShown === 'avg' ? 'mean' : statisticShown}`
    if (shown === null) {
      // An engine with other statistics of this latency lacks only this one.
      const others = Object.values(reported).some(Boolean)
      return {
        label: statistic === 'avg' && !others ? label : named,
        now: NOT_REPORTED,
        history: null,
      }
    }
    const { mean, percentiles } = LATENCY_FIELDS[latency]
    return {
      // Off the average, each says which statistic it is: the control that
      // chose it may be on another panel, and a mean standing in for a
      // percentile would read as a healthy tail.
      label: statistic === 'avg' ? label : named,
      now: valueOrPending(pickLatencyValue(shown, metric(mean), metric(percentiles))),
      history: engineSeries(LATENCY_SERIES[latency][shown], historyKey),
    }
  }

  const { goodput } = source
  // Goodput is read off a latency's histogram, whose group is its p99's.
  const reported = (latency: LatencyDimension) => reports(LATENCY_GROUPS[latency].p99)
  const at = (latency: LatencyDimension): number | null => {
    if (!reported(latency)) return null
    const { buckets, pct, objective } = GOODPUT_FIELDS[latency]
    // The backend's own figure, at the default objective, covers an engine that
    // ships no buckets yet.
    return recomputeGoodputPct(metric(buckets), slo[objective]) ?? metric(pct)
  }
  if (goodput === 'combined') {
    return {
      now: (['ttft', 'itl', 'e2e'] as const).some(reported)
        ? valueOrPending(combinedGoodput(at('ttft'), at('itl'), at('e2e')))
        : NOT_REPORTED,
      history: null,
    }
  }
  return {
    label: `${label} ≤ ${formatSloThreshold(slo[GOODPUT_FIELDS[goodput].objective])}`,
    now: reported(goodput) ? valueOrPending(at(goodput)) : NOT_REPORTED,
    history: null,
  }
}

const LATENCY_FIELDS = {
  ttft: { mean: 'ttft_ms', percentiles: 'ttft_percentiles' },
  itl: { mean: 'inter_token_latency_ms', percentiles: 'itl_percentiles' },
  tpot: { mean: 'tpot_ms', percentiles: 'tpot_percentiles' },
  e2e: { mean: 'e2e_latency_ms', percentiles: 'e2e_percentiles' },
} as const satisfies Record<
  LatencyDimension,
  Record<'mean' | 'percentiles', keyof EngineMetrics>
>

const GOODPUT_FIELDS = {
  ttft: { buckets: 'ttft_buckets', pct: 'ttft_goodput_pct', objective: 'ttftMs' },
  itl: { buckets: 'itl_buckets', pct: 'itl_goodput_pct', objective: 'itlMs' },
  tpot: { buckets: 'tpot_buckets', pct: 'tpot_goodput_pct', objective: 'tpotMs' },
  e2e: { buckets: 'e2e_buckets', pct: 'e2e_goodput_pct', objective: 'e2eMs' },
} as const satisfies Record<
  LatencyDimension,
  Record<'buckets' | 'pct', keyof EngineMetrics> & { objective: keyof SloThresholds }
>

/** One reading per member. They are one quantity many times over, so they share
 *  a scale and a colour slot. */
function familyReadings(family: SeriesFamily, snapshot: MetricsSnapshot): SeriesReading[] {
  return family.members(snapshot).map(({ id, label, value, history }) => ({
    id,
    label,
    unit: family.unit,
    now: { state: 'value', value },
    max: family.max,
    history,
    charted: true,
    limits: null,
    targets: [],
    detail: null,
    headline: false,
    part: false,
    slot: 0,
  }))
}

function valueOrPending(value: number | null): Reading {
  return value === null ? { state: 'pending' } : { state: 'value', value }
}

/** Whether a series that is quiet at zero has nothing to say. "Not reported" is
 *  something: it tells a healthy engine from one that keeps no such count. */
function isQuiet(now: Reading): boolean {
  return now.state === 'pending' || (now.state === 'value' && now.value <= 0)
}

/** Nothing can be read against a scale of zero, so it is no scale. */
function fullScale(max: number | null | undefined): number | null {
  return max !== null && max !== undefined && max > 0 ? max : null
}

function readsFrom<K extends PanelDescription['source']>(
  described: Described,
  source: K,
): described is Extract<Described, { description: { source: K } }> {
  return described.description.source === source
}
