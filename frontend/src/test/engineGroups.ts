/**
 * The metric-group lists real engine types declare, shared by the specs that
 * hand a panel or the aggregate an engine of that shape (ADR-0004). Not a spec
 * itself: vitest only collects `*.test.*`.
 */

import { METRIC_GROUPS, type MetricGroup } from '@/types/metrics'

/** The groups only some engines have a figure for: request slots, and where a
 *  mixture of experts keeps its experts. */
const ENGINE_SPECIFIC: MetricGroup[] = ['RequestSlots', 'ExpertPlacement']

/** What an SGLang engine reports (#129): everything but TPOT, batch size and
 *  preemptions, which it has no counter for. */
export const SGLANG_GROUPS: MetricGroup[] = METRIC_GROUPS.filter(
  (group) =>
    ![...ENGINE_SPECIFIC, 'TpotMean', 'TpotPercentiles', 'BatchSize', 'Preemptions'].includes(
      group,
    ),
)

/** What a llama.cpp server reports (#131): throughput, the requests in flight,
 *  speculative decoding and the mean inter-token latency, in wire order. */
export const LLAMA_CPP_GROUPS: MetricGroup[] = [
  'Throughput',
  'ActiveRequests',
  'SpeculativeDecoding',
  'ItlMean',
]

/** What an infernix server reports: everything but batch size, the
 *  inter-token latency, which no series of its measures, and TPOT
 *  percentiles — its TPOT mean comes from decode counters, which have no
 *  distribution. Preemptions it does count. */
export const INFERNIX_GROUPS: MetricGroup[] = METRIC_GROUPS.filter(
  (group) =>
    ![...ENGINE_SPECIFIC, 'BatchSize', 'ItlMean', 'ItlPercentiles', 'TpotPercentiles'].includes(
      group,
    ),
)

/** What a Hibana server reports: throughput, the requests in flight and
 *  finished, and the TTFT p50 and p95 it computes itself — no TTFT mean, and
 *  no histogram for a p99 or goodput. */
export const HIBANA_GROUPS: MetricGroup[] = [
  'Throughput',
  'ActiveRequests',
  'RequestTotal',
  'TtftPercentiles',
]

/** What a Basalt server reports, serving a mixture of experts: throughput,
 *  the requests in flight and finished against its request slots, the prefix
 *  cache, speculative decoding, TTFT, end-to-end and TPOT latency with their
 *  histograms, and where its experts live. No batch size, preemptions, queue
 *  time, KV cache or inter-token latency. */
export const BASALT_GROUPS: MetricGroup[] = [
  'Throughput',
  'ActiveRequests',
  'RequestTotal',
  'PrefixCache',
  'SpeculativeDecoding',
  'TtftMean',
  'TtftPercentiles',
  'TtftTail',
  'E2eMean',
  'E2ePercentiles',
  'TpotMean',
  'TpotPercentiles',
  'RequestSlots',
  'ExpertPlacement',
]
