/**
 * Global selector for which latency value the dashboard surfaces in TTFT,
 * E2E, and ITL tiles. "avg" matches the historical default; p50/p95/p99
 * pull from the histogram-derived percentiles exposed by the backend.
 *
 * Lives here rather than beside `LatencyModeControl` so the control file
 * exports only its component — a file mixing component and non-component
 * exports breaks Vite fast refresh (`react-refresh/only-export-components`).
 */

import type { EngineSeriesName } from './metricsHistoryStore'
import type { LatencyPercentiles, MetricGroup } from '@/types/metrics'

export type LatencyMode = 'avg' | 'p50' | 'p95' | 'p99'

export const DEFAULT_LATENCY_MODE: LatencyMode = 'avg'

export function isLatencyMode(v: string): v is LatencyMode {
  return v === 'avg' || v === 'p50' || v === 'p95' || v === 'p99'
}

export function parseLatencyMode(raw: string | null | undefined): LatencyMode {
  if (raw && isLatencyMode(raw)) return raw
  return DEFAULT_LATENCY_MODE
}

export function serializeLatencyMode(mode: LatencyMode): string {
  return mode
}

/**
 * Resolve the millisecond value to display for a given latency dimension.
 * Returns null when the requested mode has no data (e.g. percentiles not
 * yet observed) so consumers render a dash.
 */
export function pickLatencyValue(
  mode: LatencyMode,
  avgMs: number | null,
  percentiles: LatencyPercentiles | null,
): number | null {
  if (mode === 'avg') return avgMs
  if (!percentiles) return null
  if (mode === 'p50') return percentiles.p50_ms
  if (mode === 'p95') return percentiles.p95_ms
  return percentiles.p99_ms
}

/** Which statistics of one latency dimension an engine reports (ADR-0004),
 *  one flag per latency mode. */
export type ReportedLatencyStatistics = Readonly<Record<LatencyMode, boolean>>

/**
 * The metric group each statistic of each latency dimension is reported in
 * (ADR-0004): the mean in its own group, and the percentiles in the group of
 * the histogram they are read off, with its goodput and buckets. TTFT's p99
 * sits with its histogram in a group of its own, `TtftTail`, so an engine can
 * report TTFT's p50 and p95 without them.
 */
export const LATENCY_GROUPS = {
  ttft: { avg: 'TtftMean', p50: 'TtftPercentiles', p95: 'TtftPercentiles', p99: 'TtftTail' },
  e2e: { avg: 'E2eMean', p50: 'E2ePercentiles', p95: 'E2ePercentiles', p99: 'E2ePercentiles' },
  itl: { avg: 'ItlMean', p50: 'ItlPercentiles', p95: 'ItlPercentiles', p99: 'ItlPercentiles' },
  tpot: {
    avg: 'TpotMean',
    p50: 'TpotPercentiles',
    p95: 'TpotPercentiles',
    p99: 'TpotPercentiles',
  },
} as const satisfies Record<string, Record<LatencyMode, MetricGroup>>

/** A latency dimension: time to first token, end to end, inter-token, per output token. */
export type LatencyDimension = keyof typeof LATENCY_GROUPS

/**
 * Which series carries each latency dimension under each statistic. The
 * percentile series are ingested alongside the averages, so switching the mode
 * re-reads history rather than starting a new one.
 */
export const LATENCY_SERIES = {
  ttft: { avg: 'ttft', p50: 'ttftP50', p95: 'ttftP95', p99: 'ttftP99' },
  itl: { avg: 'interTokenLatency', p50: 'itlP50', p95: 'itlP95', p99: 'itlP99' },
  e2e: { avg: 'e2eLatency', p50: 'e2eP50', p95: 'e2eP95', p99: 'e2eP99' },
  tpot: { avg: 'tpot', p50: 'tpotP50', p95: 'tpotP95', p99: 'tpotP99' },
} as const satisfies Record<LatencyDimension, Record<LatencyMode, EngineSeriesName>>

/** Which statistics of one latency dimension an engine reports, given the
 *  panel's `reports` predicate. */
export function reportedLatencyStatistics(
  dimension: LatencyDimension,
  reports: (group: MetricGroup) => boolean,
): ReportedLatencyStatistics {
  const groups = LATENCY_GROUPS[dimension]
  return {
    avg: reports(groups.avg),
    p50: reports(groups.p50),
    p95: reports(groups.p95),
    p99: reports(groups.p99),
  }
}

/**
 * The statistic a latency panel can actually show in the chosen mode, given
 * what its engine reports — null when it reports none it could.
 *
 * A percentile mode on an engine that does not report that percentile falls
 * back to the mean, and the caller **labels it as the mean**: a mean under a
 * percentile heading is exactly how a tail-latency problem gets read as a
 * healthy average. The reverse never happens — the average mode does not borrow
 * a percentile, because a p50 under "avg" would be the same misreading turned
 * around — and neither does one percentile borrow another.
 */
export function shownLatencyStatistic(
  mode: LatencyMode,
  reported: ReportedLatencyStatistics,
): LatencyMode | null {
  if (mode !== 'avg' && reported[mode]) return mode
  return reported.avg ? 'avg' : null
}

/** Title-friendly label for the active mode. */
export function latencyModeLabel(mode: LatencyMode): string {
  if (mode === 'avg') return 'avg'
  return mode
}
