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
import { chosenColor, type ColorChoice, type DashboardColors } from './colors'
import { hasHistory, shownSeries, type PanelForm } from './forms'
import type { Limits } from './limits'
import type { DashboardPanel } from './schema'

/** A series' current value, with the two ways of having none kept apart. */
export type Reading =
  | { state: 'value'; value: number }
  /** Reported, nothing there. Reads "no reading yet", or "no reading now" on an
   *  engine that has served requests. */
  | { state: 'pending'; served?: boolean }
  /** The source never gives it. Reads "not reported", or the series' own word
   *  for that, never a zero or a dash (ADR-0004). */
  | { state: 'not-reported'; word?: string }

/** One series as a form draws it. */
export interface SeriesReading {
  id: string
  label: string
  unit: Unit
  /** Of a token total: the largest its form has room for in full. A larger one
   *  is written compact, and so is every one where this is missing. */
  fullTo?: number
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
  /** It can be pending: its place has room for the words of that too. */
  awaited: boolean
  /** Nothing to say while it is zero: a form keeps its place and leaves it
   *  empty. */
  quiet: boolean
  /** The sum of the parts: it gives a stack its header value and its limits. */
  headline: boolean
  /** One of the description's additive parts. */
  part: boolean
  /** The color it wears: one of the preset's eight, or one the operator picked.
   *  `paint` makes it readable in the theme on screen. */
  color: ColorChoice
}

/** A description and what it is read off. */
export type Described =
  | { description: GpuDescription; subject: GpuSubject }
  | { description: HostDescription; subject: MetricsSnapshot }
  | { description: EngineDescription; subject: EngineSubject }

/**
 * The series a panel shows, read off the target. `colors` are the document's: a
 * caller that draws nothing leaves them out.
 *
 * A series that is quiet at zero says nothing below the last one that is not,
 * and keeps its place there. Above that it says its zero, or it would be a hole
 * between two others; and so it does on its own, in a panel left empty by it.
 */
export function resolveReadings(
  described: Described,
  panel: Pick<DashboardPanel, 'type' | 'form' | 'series' | 'colors'>,
  colors?: DashboardColors,
): SeriesReading[] {
  const color = (id: string) => chosenColor(colors, panel, id)
  if (readsFrom(described, 'host') && described.description.family) {
    return familyReadings(described.description.family, described.subject, color)
  }

  const { series, parts } = described.description
  const measured = measure(described)
  const selection = shownSeries(panel)
  const shown = series
    .map((traits, i): SeriesReading => ({
      id: traits.id,
      label: traits.label,
      unit: traits.unit,
      charted: hasHistory(traits),
      headline: traits.id === parts?.of,
      part: parts?.series.includes(traits.id) ?? false,
      color: color(traits.id),
      quiet: false,
      ...measured[i],
    }))
    .filter(({ id }) => selection.includes(id))
  const minor = new Set(series.filter(({ quietAtZero }) => quietAtZero).map(({ id }) => id))
  const loud = shown.findLastIndex(({ id, now }) => !minor.has(id) || !isQuiet(now))

  return shown.map((reading, i) => ({ ...reading, quiet: loud >= 0 && i > loud }))
}

/**
 * Whether a panel has nothing to read yet, where its source has something to
 * report. Totals do not count: they start at zero, so one says nothing alone.
 */
export function isUnread(readings: readonly SeriesReading[]): boolean {
  const told = readings.filter(({ charted, max }) => charted || max !== null)
  return (
    told.some(({ now }) => now.state === 'pending') &&
    told.every(({ now }) => now.state !== 'value')
  )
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
interface Measured
  extends Pick<
    SeriesReading,
    'now' | 'max' | 'limits' | 'targets' | 'history' | 'detail' | 'awaited'
  > {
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
    now: value === null ? { ...NOT_REPORTED, word: series.missing } : { state: 'value', value },
    max: fullScale(typeof series.max === 'function' ? series.max(subject) : series.max),
    limits: (typeof series.limits === 'function' ? series.limits(subject) : series.limits) ?? null,
    targets: [],
    history: value === null || !series.history ? null : historyKey(series.history),
    detail: series.detail?.(subject) ?? null,
    // A device has a value or does not report one.
    awaited: false,
  }
}

function measureEngine(series: EngineSeries, subject: EngineSubject): Measured {
  const { max } = series
  const { now, ...measured } = measureSource(series, subject)
  return {
    max: fullScale(typeof max === 'string' ? subject.metric(max) : max),
    limits: series.limits ?? null,
    targets: series.targets ?? [],
    detail: series.detail?.(subject) ?? null,
    awaited: now.state !== 'not-reported',
    now: now.state === 'pending' ? { ...now, served: hasServed(subject.metric) } : now,
    ...measured,
  }
}

/** Whether an engine has answered requests that its totals count. One it has not
 *  can still have answered others: the first since the dashboard watches it, and
 *  those before a reset. */
export function hasServed(
  metric: (total: (typeof SERVED_TOTALS)[number]) => number | null | undefined,
): boolean {
  return SERVED_TOTALS.some((total) => (metric(total) ?? 0) > 0)
}
const SERVED_TOTALS = ['total_requests', 'total_prompt_tokens', 'total_generation_tokens'] as const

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
 *  a scale and a color. */
function familyReadings(
  family: SeriesFamily,
  snapshot: MetricsSnapshot,
  color: (id: string) => ColorChoice,
): SeriesReading[] {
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
    awaited: false,
    quiet: false,
    headline: false,
    part: false,
    color: color(id),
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
