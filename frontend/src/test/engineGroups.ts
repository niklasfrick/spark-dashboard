/**
 * The metric-group lists real engine types declare, shared by the specs that
 * hand a panel or the aggregate an engine of that shape (ADR-0004). Not a spec
 * itself: vitest only collects `*.test.*`.
 */

import { METRIC_GROUPS, type MetricGroup } from '@/types/metrics'

/** The groups only some engines have a figure for: request slots, and where a
 *  mixture of experts keeps its experts and how busy they are. */
const ENGINE_SPECIFIC: MetricGroup[] = ['RequestSlots', 'ExpertPlacement', 'ExpertActivity']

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
 *  histograms, and where its experts live and how busy they are. No batch size,
 *  preemptions, queue time, KV cache or inter-token latency. */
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
  'ExpertActivity',
]

/** What a TensorRT-LLM 1.3 server reports: throughput, the requests it
 *  finished, queue time, the prefix cache, speculative decoding, and TTFT,
 *  end-to-end and TPOT latency with their histograms. Its requests in flight,
 *  KV cache and slots are stale between finished requests, so not reported;
 *  no batch size, preemptions or inter-token latency. */
export const TENSORRT_LLM_1_3_GROUPS: MetricGroup[] = [
  'Throughput',
  'RequestTotal',
  'QueueTime',
  'PrefixCache',
  'SpeculativeDecoding',
  'TtftMean',
  'TtftPercentiles',
  'TtftTail',
  'E2eMean',
  'E2ePercentiles',
  'TpotMean',
  'TpotPercentiles',
]

/** What a TensorRT-LLM 1.4 server launched with iteration stats reports:
 *  1.3's groups, and its requests in flight, KV cache and slots, which it
 *  refreshes live. */
export const TENSORRT_LLM_GROUPS: MetricGroup[] = METRIC_GROUPS.filter((group) =>
  [...TENSORRT_LLM_1_3_GROUPS, 'ActiveRequests', 'KvCache', 'RequestSlots'].includes(group),
)

/** What a TensorFold server reports when started without phase metrics: all
 *  but queue time, batch size (tokens per decode round is draft acceptance),
 *  inter-token latency (its only per-token histogram is TPOT's) and what the
 *  experts do. Its prompt cache and preemptions show once a scrape carries
 *  them, as a launch with --prompt-cache-gib does from the start. */
export const TENSORFOLD_GROUPS: MetricGroup[] = METRIC_GROUPS.filter(
  (group) =>
    ![
      'QueueTime',
      'BatchSize',
      'ItlMean',
      'ItlPercentiles',
      'ExpertPlacement',
      'ExpertActivity',
    ].includes(group),
)

/** What a TensorFold server started with TENSORFOLD_PHASE_METRICS=1 reports:
 *  the queue time of each request too. */
export const TENSORFOLD_PHASE_GROUPS: MetricGroup[] = METRIC_GROUPS.filter((group) =>
  [...TENSORFOLD_GROUPS, 'QueueTime'].includes(group),
)

/** What a DGPP server reports with prefix caching enabled: every serving
 *  group except batch size (no cross-phase iteration token histogram),
 *  preemptions (no preemption/swap counter), expert placement (weights stay
 *  resident) and expert activity (no per-expert counters). */
export const DGPP_GROUPS: MetricGroup[] = METRIC_GROUPS.filter(
  (group) => !['BatchSize', 'Preemptions', 'ExpertPlacement', 'ExpertActivity'].includes(group),
)

/** What a DGPP server started with --no-prefix-cache reports: DGPP_GROUPS
 *  without PrefixCache. */
export const DGPP_NO_PREFIX_GROUPS: MetricGroup[] = DGPP_GROUPS.filter(
  (group) => group !== 'PrefixCache',
)
