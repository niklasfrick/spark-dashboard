import { describe, it, expect } from 'vitest'
import {
  aggregateCoverage,
  aggregateEngineMetrics,
  aggregateEngines,
  groupRunningByProvider,
  includedIn,
  panelCoverage,
} from './engineAggregate'
import { INFERNIX_GROUPS, SGLANG_GROUPS } from '@/test/engineGroups'
import { HF_QWEN, QWEN_AVATAR, TINYLLAMA, ollamaEngine } from '@/test/ollama'
import {
  METRIC_GROUPS,
  type EngineMetrics,
  type EngineSnapshot,
  type EngineStatus,
  type MetricGroup,
} from '@/types/metrics'

function fullMetrics(overrides: Partial<EngineMetrics> = {}): EngineMetrics {
  return {
    tokens_per_sec: 100,
    avg_tokens_per_sec: 80,
    per_request_tps: 50,
    ttft_ms: 120,
    active_requests: 2,
    queued_requests: 1,
    kv_cache_percent: 40,
    kv_cache_is_estimated: false,
    total_requests: 10,
    e2e_latency_ms: 500,
    prompt_tokens_per_sec: 200,
    avg_prompt_tokens_per_sec: 180,
    per_request_prompt_tps: 70,
    swapped_requests: 0,
    prefix_cache_hit_rate: 30,
    queue_time_ms: 50,
    inter_token_latency_ms: 25,
    preemptions_total: 0,
    total_prompt_tokens: 1000,
    total_generation_tokens: 2000,
    prefix_cache_queries_total: 5000,
    avg_batch_size: 4,
    ttft_percentiles: null,
    itl_percentiles: null,
    e2e_percentiles: null,
    ttft_goodput_pct: null,
    itl_goodput_pct: null,
    e2e_goodput_pct: null,
    ttft_buckets: null,
    itl_buckets: null,
    e2e_buckets: null,
    tpot_ms: 28,
    tpot_percentiles: null,
    tpot_goodput_pct: null,
    tpot_buckets: null,
    spec_decode_draft_tokens_total: null,
    spec_decode_accepted_tokens_total: null,
    spec_decode_drafts_total: null,
    spec_decode_acceptance_rate: null,
    spec_decode_acceptance_rate_live: null,
    spec_decode_mean_acceptance_length: null,
    request_slots: null,
    experts_total: null,
    experts_on_gpu: null,
    expert_gpu_cache_mib: null,
    expert_host_ram_mib: null,
    ...overrides,
  }
}

function engine(
  status: EngineStatus['type'],
  metrics: EngineMetrics | null = fullMetrics(),
  endpoint = 'http://localhost:8000',
  reporting: Pick<EngineSnapshot, 'metric_groups' | 'metrics_off' | 'metrics_error'> = {},
): EngineSnapshot {
  return {
    engine_type: 'Vllm',
    endpoint,
    status: status === 'Error' ? { type: 'Error', message: 'boom' } : { type: status },
    model: { name: 'test/model', parameter_size: null, quantization: null, precision: null, tensor_type: null, model_type: null, pipeline_tag: null, hf_org: null, avatar_url: null },
    metrics,
    retained_since: null,
    recent_requests: [],
    deployment_mode: 'Docker',
    ...reporting,
  }
}

/** A running engine that declares only `groups` — a non-vLLM engine. */
function reporting(metrics: EngineMetrics | null, groups: MetricGroup[]): EngineSnapshot {
  return engine('Running', metrics, 'http://localhost:8001', { metric_groups: groups })
}

/** Every group at `count` — the coverage of a host whose engines all report everything. */
function everyGroup(count: number): Record<MetricGroup, number> {
  return Object.fromEntries(METRIC_GROUPS.map((g) => [g, count])) as Record<MetricGroup, number>
}

describe('aggregateEngines', () => {
  it('returns empty snapshot with zero engines', () => {
    const snap = aggregateEngines([])
    expect(snap.running_count).toBe(0)
    expect(snap.total_count).toBe(0)
    expect(snap.tokens_per_sec).toBeNull()
    expect(snap.ttft_ms).toBeNull()
    expect(snap.kv_cache_percent).toBeNull()
  })

  it('counts Running separately from total', () => {
    const engines = [
      engine('Running'),
      engine('Stopped'),
      engine('Loading'),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.running_count).toBe(1)
    expect(snap.total_count).toBe(3)
  })

  it('sums the experts of the engines that report them, the GPU cache and the host-RAM copy apart', () => {
    const experts = fullMetrics({
      experts_total: 10_240,
      experts_on_gpu: 8_192,
      expert_gpu_cache_mib: 17_282,
      expert_host_ram_mib: 17_969,
    })
    const snap = aggregateEngines([
      reporting(experts, ['ActiveRequests', 'ExpertPlacement']),
      reporting({ ...experts, expert_gpu_cache_mib: 1_000 }, ['ExpertPlacement']),
      // Declares no expert placement: its figures stay out, never summed in as zeros.
      reporting(fullMetrics({ expert_host_ram_mib: 99 }), ['ActiveRequests']),
    ])
    expect(snap.experts_total).toBe(20_480)
    expect(snap.experts_on_gpu).toBe(16_384)
    expect(snap.expert_gpu_cache_mib).toBe(18_282)
    expect(snap.expert_host_ram_mib).toBe(35_938)
  })

  describe('request slots', () => {
    /** What vLLM declares: every group but request slots and expert placement. */
    const VLLM = METRIC_GROUPS.filter((g) => g !== 'RequestSlots' && g !== 'ExpertPlacement')
    const slotted = (active: number, slots: number, endpoint: string) =>
      engine('Running', fullMetrics({ active_requests: active, request_slots: slots }), endpoint, {
        metric_groups: ['ActiveRequests', 'RequestSlots'],
      })

    it('sums the slots of every engine the active requests are counted on', () => {
      const snap = aggregateEngines([
        slotted(2, 8, 'http://localhost:8000'),
        slotted(1, 4, 'http://localhost:8001'),
        // Slots without active requests: nothing in the count runs in them.
        engine('Running', fullMetrics({ request_slots: 99 }), 'http://localhost:8002', {
          metric_groups: ['RequestSlots'],
        }),
      ])
      expect(snap.active_requests).toBe(3)
      expect(snap.request_slots).toBe(12)
    })

    it('has none on a vLLM beside a Basalt: 21 requests are not read against 8 slots', () => {
      const snap = aggregateEngines([
        engine('Running', fullMetrics({ active_requests: 13 }), 'http://localhost:8000', {
          metric_groups: VLLM,
        }),
        slotted(8, 8, 'http://localhost:8001'),
      ])
      expect(snap.active_requests).toBe(21)
      expect(snap.request_slots).toBeNull()
    })
  })

  it('sums additive fields across running engines only', () => {
    const engines = [
      engine('Running', fullMetrics({ tokens_per_sec: 100, active_requests: 2, total_requests: 10 })),
      engine('Running', fullMetrics({ tokens_per_sec: 150, active_requests: 3, total_requests: 20 })),
      engine('Stopped', fullMetrics({ tokens_per_sec: 999, active_requests: 999, total_requests: 999 })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.tokens_per_sec).toBe(250)
    expect(snap.active_requests).toBe(5)
    expect(snap.total_requests).toBe(30)
  })

  it('sums cumulative token totals across running engines only', () => {
    const engines = [
      engine('Running', fullMetrics({ total_prompt_tokens: 1_000, total_generation_tokens: 5_000 })),
      engine('Running', fullMetrics({ total_prompt_tokens: 2_500, total_generation_tokens: 7_500 })),
      engine('Stopped', fullMetrics({ total_prompt_tokens: 999, total_generation_tokens: 999 })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.total_prompt_tokens).toBe(3_500)
    expect(snap.total_generation_tokens).toBe(12_500)
  })

  it('sums cumulative prefix-cache queries across running engines only', () => {
    const engines = [
      engine('Running', fullMetrics({ prefix_cache_queries_total: 1_000 })),
      engine('Running', fullMetrics({ prefix_cache_queries_total: 2_500 })),
      engine('Stopped', fullMetrics({ prefix_cache_queries_total: 999 })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.prefix_cache_queries_total).toBe(3_500)
  })

  it('returns null prefix-cache queries when every running engine reports null', () => {
    const engines = [
      engine('Running', fullMetrics({ prefix_cache_queries_total: null })),
      engine('Running', fullMetrics({ prefix_cache_queries_total: null })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.prefix_cache_queries_total).toBeNull()
  })

  it('sums spec-decode counters and recomputes TAR/mean-length from the sums', () => {
    // Deliberately UNEQUAL draft volumes so the sum-weighted TAR cannot be
    // confused with a naive per-engine average:
    //   Engine A: 720 accepted / 800 draft / 200 draft-attempts (TAR 90%)
    //   Engine B:  20 accepted / 200 draft / 100 draft-attempts (TAR 10%)
    //   sum-derived TAR = 740/1000 = 74%   (naive mean of 90,10 would be 50%)
    //   mean acceptance length = 740/300 = 2.4667
    const engines = [
      engine(
        'Running',
        fullMetrics({
          spec_decode_accepted_tokens_total: 720,
          spec_decode_draft_tokens_total: 800,
          spec_decode_drafts_total: 200,
          spec_decode_acceptance_rate: 90,
        }),
      ),
      engine(
        'Running',
        fullMetrics({
          spec_decode_accepted_tokens_total: 20,
          spec_decode_draft_tokens_total: 200,
          spec_decode_drafts_total: 100,
          spec_decode_acceptance_rate: 10,
        }),
      ),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.spec_decode_accepted_tokens_total).toBe(740)
    expect(snap.spec_decode_draft_tokens_total).toBe(1_000)
    expect(snap.spec_decode_drafts_total).toBe(300)
    // 74, NOT the naive average of 90 and 10 (= 50).
    expect(snap.spec_decode_acceptance_rate).toBeCloseTo(74, 5)
    expect(snap.spec_decode_mean_acceptance_length).toBeCloseTo(740 / 300, 5)
  })

  // SGLang reports its acceptance figures as gauges and keeps no token
  // counters, so it cannot enter the pooled sums; it enters with its own
  // figures, weighted by its draft rounds — counted in the coverage, and in
  // the figure too.
  it('weights in an engine that reports only acceptance figures by its draft rounds', () => {
    const vllm = engine(
      'Running',
      fullMetrics({
        spec_decode_accepted_tokens_total: 720,
        spec_decode_draft_tokens_total: 800,
        spec_decode_drafts_total: 300,
        spec_decode_acceptance_rate: 90,
        spec_decode_mean_acceptance_length: 2.4,
      }),
      'http://localhost:8000',
    )
    const sglang = {
      ...engine(
        'Running',
        fullMetrics({
          spec_decode_drafts_total: 100,
          spec_decode_acceptance_rate: 50,
          spec_decode_mean_acceptance_length: 1.2,
        }),
        'http://localhost:30000',
      ),
      engine_type: 'Sglang' as const,
    }

    const snap = aggregateEngines([vllm, sglang])
    // The pool (vLLM): TAR 720/800 = 90%, length 720/300 = 2.4, over 300
    // rounds; SGLang: 50% and 1.2 over 100 rounds.
    expect(snap.spec_decode_acceptance_rate).toBeCloseTo((90 * 300 + 50 * 100) / 400, 5)
    expect(snap.spec_decode_mean_acceptance_length).toBeCloseTo((2.4 * 300 + 1.2 * 100) / 400, 5)
    // The token counters are vLLM's alone; the draft rounds are everyone's.
    expect(snap.spec_decode_accepted_tokens_total).toBe(720)
    expect(snap.spec_decode_drafts_total).toBe(400)
    expect(snap.coverage.included.SpeculativeDecoding).toBe(2)

    // Alone, SGLang engines combine by their rounds too.
    const alone = aggregateEngines([
      sglang,
      {
        ...sglang,
        endpoint: 'http://localhost:30001',
        metrics: fullMetrics({
          spec_decode_drafts_total: 300,
          spec_decode_acceptance_rate: 70,
          spec_decode_mean_acceptance_length: 2,
        }),
      },
    ])
    expect(alone.spec_decode_acceptance_rate).toBeCloseTo((50 * 100 + 70 * 300) / 400, 5)
    expect(alone.spec_decode_mean_acceptance_length).toBeCloseTo((1.2 * 100 + 2 * 300) / 400, 5)
  })

  it('blends live TAR weighted by each engine draft-token volume', () => {
    // Engine A: live 80%, 800 draft tokens; Engine B: live 20%, 200 draft.
    // Weighted mean = (80*800 + 20*200) / 1000 = 68.
    const engines = [
      engine(
        'Running',
        fullMetrics({
          spec_decode_acceptance_rate_live: 80,
          spec_decode_draft_tokens_total: 800,
        }),
      ),
      engine(
        'Running',
        fullMetrics({
          spec_decode_acceptance_rate_live: 20,
          spec_decode_draft_tokens_total: 200,
        }),
      ),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.spec_decode_acceptance_rate_live).toBeCloseTo(68, 5)
  })

  it('leaves spec-decode fields null when no running engine reports them', () => {
    const snap = aggregateEngines([engine('Running', fullMetrics())])
    expect(snap.spec_decode_draft_tokens_total).toBeNull()
    expect(snap.spec_decode_acceptance_rate).toBeNull()
    expect(snap.spec_decode_acceptance_rate_live).toBeNull()
    expect(snap.spec_decode_mean_acceptance_length).toBeNull()
  })

  it('weighted mean for latencies uses total_requests as the weight', () => {
    // Engine A: ttft 100ms, 10 requests; Engine B: ttft 500ms, 90 requests
    // Weighted mean = (100*10 + 500*90) / 100 = 460
    const engines = [
      engine('Running', fullMetrics({ ttft_ms: 100, total_requests: 10 })),
      engine('Running', fullMetrics({ ttft_ms: 500, total_requests: 90 })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.ttft_ms).toBeCloseTo(460, 5)
  })

  it('weights inter-token latency by generated tokens, not by requests', () => {
    // Engine A: ITL 20ms, 10 requests; Engine B: ITL 80ms, 40 requests; both
    // 2000 generated tokens. By tokens (20*2000 + 80*2000) / 4000 = 50 — by
    // requests it would be (20*10 + 80*40) / 50 = 68.
    const engines = [
      engine('Running', fullMetrics({ inter_token_latency_ms: 20, total_requests: 10 })),
      engine('Running', fullMetrics({ inter_token_latency_ms: 80, total_requests: 40 })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.inter_token_latency_ms).toBeCloseTo(50, 5)
  })

  it('weighted mean falls back to simple mean when all weights are zero', () => {
    const engines = [
      engine('Running', fullMetrics({ ttft_ms: 100, total_requests: 0 })),
      engine('Running', fullMetrics({ ttft_ms: 300, total_requests: 0 })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.ttft_ms).toBe(200)
  })

  it('weighted mean falls back to simple mean when all weights are null', () => {
    const engines = [
      engine('Running', fullMetrics({ ttft_ms: 100, total_requests: null })),
      engine('Running', fullMetrics({ ttft_ms: 300, total_requests: null })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.ttft_ms).toBe(200)
  })

  it('simple mean for KV cache percent (not a sum)', () => {
    const engines = [
      engine('Running', fullMetrics({ kv_cache_percent: 30 })),
      engine('Running', fullMetrics({ kv_cache_percent: 60 })),
      engine('Running', fullMetrics({ kv_cache_percent: 90 })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.kv_cache_percent).toBe(60)
  })

  it('skips null metric fields when aggregating', () => {
    const engines = [
      engine('Running', fullMetrics({ tokens_per_sec: 100 })),
      engine('Running', fullMetrics({ tokens_per_sec: null })),
      engine('Running', fullMetrics({ tokens_per_sec: 50 })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.tokens_per_sec).toBe(150)
  })

  it('returns null for a field when every running engine reports null', () => {
    const engines = [
      engine('Running', fullMetrics({ prefix_cache_hit_rate: null })),
      engine('Running', fullMetrics({ prefix_cache_hit_rate: null })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.prefix_cache_hit_rate).toBeNull()
  })

  it('handles engines with null metrics objects (waiting for first poll)', () => {
    const engines = [
      engine('Running', null),
      engine('Running', fullMetrics({ tokens_per_sec: 100 })),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.running_count).toBe(2)
    expect(snap.tokens_per_sec).toBe(100)
  })

  it('returns empty body when all engines are stopped but preserves total_count', () => {
    const engines = [
      engine('Stopped'),
      engine('Error'),
    ]
    const snap = aggregateEngines(engines)
    expect(snap.running_count).toBe(0)
    expect(snap.total_count).toBe(2)
    expect(snap.tokens_per_sec).toBeNull()
  })
})

describe('aggregateEngines over engines that report different metric groups', () => {
  const percentiles = (p50: number) => ({ p50_ms: p50, p95_ms: p50 * 2, p99_ms: p50 * 3 })

  it('combines a host of engines that report every group exactly as before', () => {
    // vLLM declares every group; a backend older than the declaration sends
    // none. Both must aggregate to the same figures as each other.
    const a = fullMetrics({ tokens_per_sec: 100, ttft_ms: 100, total_requests: 10, ttft_percentiles: percentiles(80), ttft_goodput_pct: 90 })
    const b = fullMetrics({ tokens_per_sec: 150, ttft_ms: 500, total_requests: 30, ttft_percentiles: percentiles(200), ttft_goodput_pct: 70, kv_cache_is_estimated: true })
    const undeclared = aggregateEngines([engine('Running', a), engine('Running', b, 'b')])
    const declared = aggregateEngines([
      engine('Running', a, 'a', { metric_groups: [...METRIC_GROUPS] }),
      engine('Running', b, 'b', { metric_groups: [...METRIC_GROUPS] }),
    ])

    expect(declared).toEqual(undeclared)
    expect(undeclared.tokens_per_sec).toBe(250)
    expect(undeclared.ttft_ms).toBeCloseTo(400, 5)
    expect(undeclared.kv_cache_is_estimated).toBe(true)
    expect(undeclared.coverage).toEqual({ running: 2, included: everyGroup(2) })
  })

  it('sums only the engines that report the group', () => {
    const snap = aggregateEngines([
      engine('Running', fullMetrics({ tokens_per_sec: 100 })),
      reporting(fullMetrics({ tokens_per_sec: 50 }), ['ActiveRequests']),
    ])

    expect(snap.tokens_per_sec).toBe(100)
    expect(snap.coverage.running).toBe(2)
    expect(snap.coverage.included.Throughput).toBe(1)
    expect(snap.coverage.included.ActiveRequests).toBe(2)
  })

  it('does not count a zero from an engine that reports nothing', () => {
    // An engine that reports no throughput is not an engine at 0 tok/s — a
    // mean over it would halve, and a sum would read as idle capacity.
    const snap = aggregateEngines([
      engine('Running', fullMetrics({ tokens_per_sec: 100, kv_cache_percent: 40 })),
      reporting(fullMetrics({ tokens_per_sec: 0, kv_cache_percent: 0 }), []),
    ])

    expect(snap.tokens_per_sec).toBe(100)
    expect(snap.kv_cache_percent).toBe(40)
    expect(snap.coverage.included).toEqual(everyGroup(1))
  })

  it('leaves out an engine whose metrics are off', () => {
    const snap = aggregateEngines([
      engine('Running', fullMetrics({ tokens_per_sec: 100 })),
      engine('Running', null, 'b', { metric_groups: [...METRIC_GROUPS], metrics_off: '--enable-metrics' }),
    ])

    expect(snap.tokens_per_sec).toBe(100)
    // Still running — it serves; it is only its metrics that are off.
    expect(snap.running_count).toBe(2)
    expect(snap.coverage).toEqual({ running: 2, included: everyGroup(1) })
  })

  it('leaves out an engine whose metrics are off even when it still carries stale figures', () => {
    const stale = fullMetrics({ tokens_per_sec: 50, active_requests: 3, ttft_ms: 500 })
    const snap = aggregateEngines([
      engine('Running', fullMetrics({ tokens_per_sec: 100, active_requests: 2, ttft_ms: 100 })),
      engine('Running', stale, 'b', { metric_groups: [...METRIC_GROUPS], metrics_off: '--enable-metrics' }),
    ])

    expect(snap.tokens_per_sec).toBe(100)
    expect(snap.active_requests).toBe(2)
    expect(snap.ttft_ms).toBe(100)
    expect(snap.coverage).toEqual({ running: 2, included: everyGroup(1) })
  })

  it('leaves out an engine whose metrics endpoint refused the key', () => {
    const stale = fullMetrics({ tokens_per_sec: 50 })
    const snap = aggregateEngines([
      engine('Running', fullMetrics({ tokens_per_sec: 100 })),
      engine('Running', stale, 'b', { metric_groups: [...METRIC_GROUPS], metrics_error: 'AuthRequired' }),
    ])

    expect(snap.tokens_per_sec).toBe(100)
    // Still running — it serves; it is only its metrics the dashboard may not read.
    expect(snap.running_count).toBe(2)
    expect(snap.coverage).toEqual({ running: 2, included: everyGroup(1) })
  })

  it('reads a figure no running engine reports as null, not zero', () => {
    const snap = aggregateEngines([
      reporting(fullMetrics({ tokens_per_sec: 100 }), ['ActiveRequests']),
      reporting(fullMetrics({ tokens_per_sec: 50 }), ['KvCache']),
    ])

    expect(snap.tokens_per_sec).toBeNull()
    expect(snap.avg_batch_size).toBeNull()
    expect(snap.coverage.included.Throughput).toBe(0)
    expect(snap.coverage.running).toBe(2)
  })

  it('weights latencies by requests only over engines that report requests', () => {
    // B reports latencies but no request counts, so it has no weight to enter a
    // request-weighted mean with — and is not counted as included in it.
    const a = engine('Running', fullMetrics({
      ttft_ms: 100,
      queue_time_ms: 20,
      ttft_percentiles: percentiles(100),
      ttft_goodput_pct: 90,
      total_requests: 10,
    }))
    const b = (groups: MetricGroup[]) => reporting(fullMetrics({
      ttft_ms: 500,
      queue_time_ms: 80,
      ttft_percentiles: percentiles(500),
      ttft_goodput_pct: 10,
      total_requests: 90,
    }), groups)

    const means = aggregateEngines([a, b(['TtftMean'])])
    expect(means.ttft_ms).toBe(100)
    expect(means.coverage.included.TtftMean).toBe(1)

    const queue = aggregateEngines([a, b(['QueueTime'])])
    expect(queue.queue_time_ms).toBe(20)
    expect(queue.coverage.included.QueueTime).toBe(1)

    const tails = aggregateEngines([a, b(['TtftPercentiles', 'TtftTail'])])
    expect(tails.ttft_percentiles).toEqual(percentiles(100))
    expect(tails.ttft_goodput_pct).toBe(90)
    expect(tails.coverage.included.TtftPercentiles).toBe(1)
    expect(tails.coverage.included.TtftTail).toBe(1)

    // Reporting requests as well, B enters with its weight: (100·10 + 500·90) / 100.
    const weighted = aggregateEngines([a, b(['TtftMean', 'RequestTotal'])])
    expect(weighted.ttft_ms).toBeCloseTo(460, 5)
    expect(weighted.coverage.included.TtftMean).toBe(2)
  })

  it('combines a TTFT p50 and p95 reported without the tail, and the tail from the engines that report it', () => {
    // A reports everything; B its TTFT p50 and p95 and its request count, and
    // no p99, buckets or goodput — its p99 is null on the wire, as the backend
    // sends it for an engine that does not report the tail.
    const a = engine('Running', fullMetrics({
      total_requests: 10,
      ttft_percentiles: percentiles(100),
      ttft_goodput_pct: 90,
    }))
    const b = reporting(fullMetrics({
      total_requests: 30,
      ttft_percentiles: { p50_ms: 300, p95_ms: 600, p99_ms: null },
    }), ['TtftPercentiles', 'RequestTotal'])

    const snap = aggregateEngines([a, b])
    // (100·10 + 300·30) / 40 and (200·10 + 600·30) / 40; the p99 is A's alone.
    expect(snap.ttft_percentiles).toEqual({ p50_ms: 250, p95_ms: 500, p99_ms: 300 })
    expect(snap.ttft_goodput_pct).toBe(90)
    expect(snap.coverage.included.TtftPercentiles).toBe(2)
    expect(snap.coverage.included.TtftTail).toBe(1)
  })

  it('masks each TTFT quantile by its own group, not the whole object by the p50 and p95’s', () => {
    const a = engine('Running', fullMetrics({ total_requests: 10, ttft_percentiles: percentiles(100) }))
    // B declares TTFT's p50 and p95 and not its tail, yet carries a p99:
    // masked like any figure of a group it does not report.
    const b = reporting(fullMetrics({
      total_requests: 30,
      ttft_percentiles: { p50_ms: 300, p95_ms: 600, p99_ms: 900 },
    }), ['TtftPercentiles', 'RequestTotal'])
    // C declares the tail alone: its p99 enters, its p50 and p95 do not.
    const c = reporting(fullMetrics({
      total_requests: 10,
      ttft_percentiles: { p50_ms: 700, p95_ms: 800, p99_ms: 500 },
    }), ['TtftTail', 'RequestTotal'])

    // p50 (100·10 + 300·30) / 40, p95 (200·10 + 600·30) / 40, p99 (300·10 + 500·10) / 20.
    expect(aggregateEngines([a, b, c]).ttft_percentiles).toEqual({
      p50_ms: 250,
      p95_ms: 500,
      p99_ms: 400,
    })
  })

  it('masks the latency of an engine outside the group, not only its weight', () => {
    // A reports every group but no request count, so no engine carries a weight;
    // B's 500 ms must be absent because B is masked, not for want of a weight.
    const a = engine('Running', fullMetrics({ ttft_ms: 100, total_requests: null }))
    const b = reporting(fullMetrics({ ttft_ms: 500 }), ['TtftMean'])

    const snap = aggregateEngines([a, b])
    expect(snap.ttft_ms).toBe(100)
    expect(snap.coverage.included.TtftMean).toBe(1)
  })

  it('combines a figure only over the engines that report its group, and weights the rest by requests', () => {
    // vLLM-shaped: every group. SGLang-shaped: every group but TPOT, batch size
    // and preemptions (it exposes none of them).
    const vllm = engine('Running', fullMetrics({
      total_requests: 10, ttft_ms: 100, tpot_ms: 20, avg_batch_size: 4, swapped_requests: 3,
    }))
    const sglang = reporting(fullMetrics({
      total_requests: 30, ttft_ms: 500, tpot_ms: 99, avg_batch_size: 9, swapped_requests: 7,
    }), SGLANG_GROUPS)

    const snap = aggregateEngines([vllm, sglang])

    // TPOT, batch size and swaps: vLLM's alone, not blended with SGLang's 99 / 9 / 7.
    expect(snap.tpot_ms).toBe(20)
    expect(snap.avg_batch_size).toBe(4)
    expect(snap.swapped_requests).toBe(3)
    expect(snap.coverage.included.TpotMean).toBe(1)
    expect(snap.coverage.included.BatchSize).toBe(1)
    expect(snap.coverage.included.Preemptions).toBe(1)
    // TTFT: request-weighted over both, (100*10 + 500*30) / 40 = 400.
    expect(snap.ttft_ms).toBeCloseTo(400, 5)
    expect(snap.coverage.included.TtftMean).toBe(2)
    expect(snap.total_requests).toBe(40)
  })

  // The inter-token latency is measured per token, so it combines by the tokens
  // each engine generated (#151): A 1000 tokens and 10 requests, B 3000 and 40.
  const itlA = fullMetrics({
    inter_token_latency_ms: 20,
    itl_percentiles: percentiles(10),
    itl_goodput_pct: 90,
    total_generation_tokens: 1000,
    total_requests: 10,
  })
  const itlB = (overrides: Partial<EngineMetrics> = {}) =>
    fullMetrics({
      inter_token_latency_ms: 80,
      itl_percentiles: percentiles(40),
      itl_goodput_pct: 50,
      total_generation_tokens: 3000,
      total_requests: 40,
      ...overrides,
    })

  it('weights the inter-token latency, its percentiles and its goodput by generated tokens', () => {
    const snap = aggregateEngines([engine('Running', itlA), engine('Running', itlB(), 'b')])

    // (20·1000 + 80·3000) / 4000 — by requests it would be (20·10 + 80·40) / 50 = 68.
    expect(snap.inter_token_latency_ms).toBeCloseTo(65, 5)
    // Per quantile, (q_A·1000 + q_B·3000) / 4000.
    expect(snap.itl_percentiles!.p50_ms).toBeCloseTo(32.5, 5)
    expect(snap.itl_percentiles!.p95_ms).toBeCloseTo(65, 5)
    expect(snap.itl_percentiles!.p99_ms).toBeCloseTo(97.5, 5)
    // (90·1000 + 50·3000) / 4000 — by requests it would be 58.
    expect(snap.itl_goodput_pct).toBeCloseTo(60, 5)
  })

  it('enters an engine that reports throughput but no request count into the inter-token latency', () => {
    // llama.cpp-shaped: it counts the tokens it generates, not its requests.
    const a = engine('Running', itlA)
    const b = (groups: MetricGroup[], overrides: Partial<EngineMetrics> = { total_requests: null }) =>
      reporting(itlB(overrides), groups)
    const bWithRequests = (groups: MetricGroup[]) => b(groups, { total_requests: 40 })

    const both = aggregateEngines([a, b(['ItlMean', 'ItlPercentiles', 'Throughput'])])
    expect(both.inter_token_latency_ms).toBeCloseTo(65, 5)
    expect(both.itl_percentiles!.p50_ms).toBeCloseTo(32.5, 5)
    expect(both.itl_goodput_pct).toBeCloseTo(60, 5)
    expect(both.coverage.included.ItlMean).toBe(2)
    expect(both.coverage.included.ItlPercentiles).toBe(2)
    // Its missing request count leaves the request total A's alone.
    expect(both.total_requests).toBe(10)

    // Declaring the mean but not the percentiles, B enters only the mean.
    const meanOnly = aggregateEngines([a, b(['ItlMean', 'Throughput'])])
    expect(meanOnly.inter_token_latency_ms).toBeCloseTo(65, 5)
    expect(meanOnly.itl_percentiles).toEqual(percentiles(10))
    expect(meanOnly.itl_goodput_pct).toBe(90)
    expect(meanOnly.coverage.included.ItlPercentiles).toBe(1)

    // Without throughput B has no tokens to weigh in with — a request count
    // does not stand in for them.
    const noTokens = aggregateEngines([a, bWithRequests(['ItlMean', 'RequestTotal'])])
    expect(noTokens.inter_token_latency_ms).toBe(20)
    expect(noTokens.coverage.included.ItlMean).toBe(1)
  })

  it('keeps TTFT, end-to-end, TPOT and queue time request-weighted, and still requires a request count', () => {
    // A: few requests, many tokens; B: many requests, few tokens.
    const a = engine('Running', fullMetrics({
      ttft_ms: 100, e2e_latency_ms: 200, tpot_ms: 10, queue_time_ms: 20, inter_token_latency_ms: 20,
      total_requests: 10, total_generation_tokens: 9000,
    }))
    const bMetrics = fullMetrics({
      ttft_ms: 500, e2e_latency_ms: 600, tpot_ms: 50, queue_time_ms: 80, inter_token_latency_ms: 80,
      total_requests: 90, total_generation_tokens: 1000,
    })

    const snap = aggregateEngines([a, engine('Running', bMetrics, 'b')])
    // (100·10 + 500·90) / 100 — by tokens it would be (100·9000 + 500·1000) / 10000 = 140.
    expect(snap.ttft_ms).toBeCloseTo(460, 5)
    expect(snap.e2e_latency_ms).toBeCloseTo(560, 5)
    expect(snap.tpot_ms).toBeCloseTo(46, 5)
    expect(snap.queue_time_ms).toBeCloseTo(74, 5)
    // ITL by tokens: (20·9000 + 80·1000) / 10000.
    expect(snap.inter_token_latency_ms).toBeCloseTo(26, 5)

    // Without a request count B leaves every request-weighted figure, and stays
    // in the inter-token latency.
    const noRequests = aggregateEngines([
      a,
      reporting(bMetrics, METRIC_GROUPS.filter((g) => g !== 'RequestTotal')),
    ])
    expect(noRequests.ttft_ms).toBe(100)
    expect(noRequests.e2e_latency_ms).toBe(200)
    expect(noRequests.tpot_ms).toBe(10)
    expect(noRequests.queue_time_ms).toBe(20)
    expect(noRequests.coverage.included.TtftMean).toBe(1)
    expect(noRequests.coverage.included.E2eMean).toBe(1)
    expect(noRequests.coverage.included.TpotMean).toBe(1)
    expect(noRequests.coverage.included.QueueTime).toBe(1)
    expect(noRequests.inter_token_latency_ms).toBeCloseTo(26, 5)
    expect(noRequests.coverage.included.ItlMean).toBe(2)
  })

  it('enters an infernix engine into TPOT and per-request decode speed, request-weighted like vLLM', () => {
    const vllm = engine('Running', fullMetrics({
      tpot_ms: 10, per_request_tps: 100, total_requests: 10, total_generation_tokens: 9000,
    }))
    const infernix = reporting(
      fullMetrics({ tpot_ms: 20, per_request_tps: 50, total_requests: 30, total_generation_tokens: 1000 }),
      INFERNIX_GROUPS,
    )

    const snap = aggregateEngines([vllm, infernix])
    // (10·10 + 20·30) / 40 and (100·10 + 50·30) / 40.
    expect(snap.tpot_ms).toBeCloseTo(17.5, 5)
    expect(snap.per_request_tps).toBeCloseTo(62.5, 5)
    expect(snap.coverage.included.TpotMean).toBe(2)
    // No distribution: its TPOT percentiles stay out.
    expect(snap.coverage.included.TpotPercentiles).toBe(1)
  })

  it('combines the inter-token latency of a vLLM-only host weighted by generated tokens', () => {
    // vLLM declares every group; a backend older than the declaration sends none.
    const undeclared = aggregateEngines([engine('Running', itlA), engine('Running', itlB(), 'b')])
    const declared = aggregateEngines([
      engine('Running', itlA, 'a', { metric_groups: [...METRIC_GROUPS] }),
      engine('Running', itlB(), 'b', { metric_groups: [...METRIC_GROUPS] }),
    ])

    expect(undeclared.inter_token_latency_ms).toBeCloseTo(65, 5)
    expect(declared.inter_token_latency_ms).toBeCloseTo(65, 5)
    expect(declared).toEqual(undeclared)
  })

  it.each([0, null])(
    'falls back to a simple mean of the inter-token latency family when no engine has generated tokens (%s)',
    (tokens) => {
      // Request counts that would give (20·10 + 80·40) / 50 = 68 do not step in.
      const itl = (inter_token_latency_ms: number, total_requests: number, goodput: number) =>
        fullMetrics({
          inter_token_latency_ms,
          itl_percentiles: percentiles(inter_token_latency_ms),
          itl_goodput_pct: goodput,
          total_requests,
          total_generation_tokens: tokens,
        })

      const snap = aggregateEngines([
        engine('Running', itl(20, 10, 90)),
        engine('Running', itl(80, 40, 50), 'b'),
      ])
      expect(snap.inter_token_latency_ms).toBe(50)
      // Per quantile, the simple mean of A's (20, 40, 60) and B's (80, 160, 240).
      expect(snap.itl_percentiles!.p50_ms).toBeCloseTo(50, 5)
      expect(snap.itl_percentiles!.p95_ms).toBeCloseTo(100, 5)
      expect(snap.itl_percentiles!.p99_ms).toBeCloseTo(150, 5)
      expect(snap.itl_goodput_pct).toBe(70)
    },
  )

  it('weights the inter-token latency by tokens only for an engine past its baseline', () => {
    const itl = (inter_token_latency_ms: number, total_requests: number, tokens: number | null) =>
      fullMetrics({ inter_token_latency_ms, total_requests, total_generation_tokens: tokens })

    // On its baseline scrape an engine has generated nothing yet, so it carries
    // no weight beside one that has — while still counted as covered.
    const baseline = aggregateEngines([
      engine('Running', itl(20, 10, 1000)),
      engine('Running', itl(80, 40, 0), 'b'),
    ])
    expect(baseline.inter_token_latency_ms).toBe(20)
    expect(baseline.coverage.included.ItlMean).toBe(2)
  })

  it('means a percentage over the engines that report it, and its estimate flag with it', () => {
    const snap = aggregateEngines([
      engine('Running', fullMetrics({ kv_cache_percent: 30, kv_cache_is_estimated: false })),
      reporting(fullMetrics({ kv_cache_percent: 60, kv_cache_is_estimated: true }), ['Throughput']),
    ])

    expect(snap.kv_cache_percent).toBe(30)
    // The estimated pool is not in the mean, so the mean is not an estimate.
    expect(snap.kv_cache_is_estimated).toBe(false)
    expect(aggregateEngineMetrics([
      engine('Running', fullMetrics({ kv_cache_is_estimated: false })),
      reporting(fullMetrics({ kv_cache_is_estimated: true }), ['Throughput']),
    ])!.kv_cache_is_estimated).toBe(false)
  })

  it('carries zero coverage when no engine is running', () => {
    expect(aggregateEngines([engine('Stopped')]).coverage).toEqual({
      running: 0,
      included: everyGroup(0),
    })
  })
})

describe('includedIn', () => {
  const requestWeighted: MetricGroup[] = [
    'TtftMean', 'TtftPercentiles', 'TtftTail', 'E2eMean', 'E2ePercentiles',
    'TpotMean', 'TpotPercentiles', 'QueueTime',
  ]
  const tokenWeighted: MetricGroup[] = ['ItlMean', 'ItlPercentiles']

  it.each(requestWeighted)('requires %s to come with request counts', (group) => {
    expect(includedIn(reporting(null, [group]), group)).toBe(false)
    expect(includedIn(reporting(null, [group, 'RequestTotal']), group)).toBe(true)
    // Active requests are not request counts, and generated tokens do not weight it.
    expect(includedIn(reporting(null, [group, 'ActiveRequests']), group)).toBe(false)
    expect(includedIn(reporting(null, [group, 'Throughput']), group)).toBe(false)
  })

  it.each(tokenWeighted)('requires %s to come with throughput, its generated tokens', (group) => {
    expect(includedIn(reporting(null, [group]), group)).toBe(false)
    expect(includedIn(reporting(null, [group, 'Throughput']), group)).toBe(true)
    // A request count is not a token count.
    expect(includedIn(reporting(null, [group, 'RequestTotal']), group)).toBe(false)
    expect(includedIn(reporting(null, [group, 'ActiveRequests']), group)).toBe(false)
  })

  it.each(['Throughput', 'KvCache', 'BatchSize', 'ActiveRequests'] as MetricGroup[])(
    'needs no request counts for %s, a sum or a plain mean',
    (group) => {
      expect(includedIn(reporting(null, [group]), group)).toBe(true)
    },
  )

  it('leaves out an engine that is not running, or whose metrics are off or refused', () => {
    expect(includedIn(engine('Stopped'), 'Throughput')).toBe(false)
    expect(includedIn(engine('Running', null, 'a', { metrics_off: '--metrics' }), 'Throughput')).toBe(false)
    expect(
      includedIn(engine('Running', null, 'a', { metrics_error: 'AuthRequired' }), 'Throughput'),
    ).toBe(false)
  })
})

describe('aggregateCoverage', () => {
  it('counts per group the running engines a figure combines, by declaration', () => {
    const coverage = aggregateCoverage([
      // Running without a first sample yet — it still reports the groups.
      engine('Running', null),
      reporting(fullMetrics(), ['Throughput', 'KvCache']),
      engine('Stopped'),
    ])

    expect(coverage.running).toBe(2)
    expect(coverage.included.Throughput).toBe(2)
    expect(coverage.included.KvCache).toBe(2)
    expect(coverage.included.ActiveRequests).toBe(1)
    expect(coverage.included.PrefixCache).toBe(1)
  })
})

describe('panelCoverage', () => {
  it('keeps the panel’s groups that some engine reports, in the panel’s order', () => {
    const coverage = aggregateCoverage([
      engine('Running'),
      reporting(fullMetrics(), ['PrefixCache']),
      reporting(fullMetrics(), []),
    ])

    expect(panelCoverage(coverage, ['PrefixCache', 'SpeculativeDecoding', 'KvCache'])).toEqual({
      running: 3,
      groups: [
        { group: 'PrefixCache', included: 2 },
        { group: 'SpeculativeDecoding', included: 1 },
        { group: 'KvCache', included: 1 },
      ],
    })
    expect(
      panelCoverage(aggregateCoverage([reporting(fullMetrics(), ['Throughput'])]), ['KvCache', 'Throughput']),
    ).toEqual({ running: 1, groups: [{ group: 'Throughput', included: 1 }] })
  })

  const ttftGroups: MetricGroup[] = ['TtftMean', 'TtftPercentiles', 'TtftTail']

  it('counts TTFT’s tail as its percentiles, once, where it covers the same engines', () => {
    const coverage = aggregateCoverage([
      engine('Running'),
      reporting(fullMetrics(), ['TtftMean', 'RequestTotal']),
    ])

    expect(panelCoverage(coverage, ttftGroups).groups).toEqual([
      { group: 'TtftMean', included: 2 },
      { group: 'TtftPercentiles', included: 1 },
    ])
    // A panel showing the tail without the p50 and p95 names it as before too.
    expect(panelCoverage(coverage, ['TtftTail', 'E2ePercentiles']).groups).toEqual([
      { group: 'TtftPercentiles', included: 1 },
      { group: 'E2ePercentiles', included: 1 },
    ])
  })

  it('counts TTFT’s tail apart where an engine reports the p50 and p95 without it', () => {
    const coverage = aggregateCoverage([
      engine('Running'),
      reporting(fullMetrics(), ['TtftPercentiles', 'RequestTotal']),
    ])

    expect(panelCoverage(coverage, ttftGroups).groups).toEqual([
      { group: 'TtftMean', included: 1 },
      { group: 'TtftPercentiles', included: 2 },
      { group: 'TtftTail', included: 1 },
    ])
  })
})

function engineWithModel(
  status: EngineStatus['type'],
  modelName: string | null,
  endpoint = 'http://localhost:8000',
  hfOrg: string | null = null,
  avatarUrl: string | null = hfOrg ? avatarOf(hfOrg) : null,
): EngineSnapshot {
  return {
    engine_type: 'Vllm',
    endpoint,
    status: status === 'Error' ? { type: 'Error', message: 'boom' } : { type: status },
    model: modelName === null ? null : { name: modelName, parameter_size: null, quantization: null, precision: null, tensor_type: null, model_type: null, pipeline_tag: null, hf_org: hfOrg, avatar_url: avatarUrl },
    metrics: null,
    retained_since: null,
    recent_requests: [],
    deployment_mode: 'Docker',
  }
}

const avatarOf = (org: string) => `https://cdn-avatars.huggingface.co/${org}.png`

describe('aggregateEngineMetrics', () => {
  it('returns null when no engine is running', () => {
    // An aggregate over nothing is not a row of zeros.
    expect(aggregateEngineMetrics([])).toBeNull()
    expect(aggregateEngineMetrics([engine('Stopped')])).toBeNull()
  })

  it('reshapes the aggregate as one engine metrics object', () => {
    const engines = [
      engine('Running', fullMetrics({ tokens_per_sec: 100, tpot_ms: 20, total_requests: 10 })),
      engine('Running', fullMetrics({ tokens_per_sec: 150, tpot_ms: 40, total_requests: 30 })),
    ]
    const metrics = aggregateEngineMetrics(engines)!

    expect(metrics.tokens_per_sec).toBe(250)
    // Weighted mean by total_requests, like TTFT and E2E: (20·10 + 40·30) / 40.
    expect(metrics.tpot_ms).toBe(35)
  })

  it('marks the KV figure estimated when any contributing pool is', () => {
    const engines = [
      engine('Running', fullMetrics({ kv_cache_is_estimated: false })),
      engine('Running', fullMetrics({ kv_cache_is_estimated: true })),
    ]
    expect(aggregateEngineMetrics(engines)!.kv_cache_is_estimated).toBe(true)
    expect(aggregateEngineMetrics([engine('Running')])!.kv_cache_is_estimated).toBe(false)
  })

  it('carries no histogram buckets, whose layouts differ per engine', () => {
    // The SLO panel falls back to the backend-computed goodput percentages,
    // which do aggregate — as weighted means.
    const metrics = aggregateEngineMetrics([
      engine('Running', fullMetrics({ ttft_buckets: [{ le_seconds: 1, cumulative_count: 5 }], ttft_goodput_pct: 90, itl_goodput_pct: 80 })),
    ])!

    expect(metrics.ttft_buckets).toBeNull()
    expect(metrics.itl_buckets).toBeNull()
    expect(metrics.e2e_buckets).toBeNull()
    expect(metrics.tpot_buckets).toBeNull()
    expect(metrics.ttft_goodput_pct).toBe(90)
    expect(metrics.itl_goodput_pct).toBe(80)
  })
})

describe('groupRunningByProvider', () => {
  it('returns [] for no engines', () => {
    expect(groupRunningByProvider([])).toEqual([])
  })

  it('groups two running engines from the same organization into one entry with count 2', () => {
    const groups = groupRunningByProvider([
      engineWithModel('Running', 'meta-llama/Llama-3.1-8B-Instruct', 'a', 'meta-llama'),
      engineWithModel('Running', 'llama8b', 'b', 'meta-llama'),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('org:meta-llama')
    expect(groups[0].label).toBe('meta-llama')
    expect(groups[0].count).toBe(2)
    expect(groups[0].logo?.url).toBe(avatarOf('meta-llama'))
  })

  it('ignores non-Running engines', () => {
    const groups = groupRunningByProvider([
      engineWithModel('Running', 'Qwen/Qwen2.5-7B-Instruct', 'a', 'Qwen'),
      engineWithModel('Stopped', 'Qwen/Qwen2.5-14B', 'b', 'Qwen'),
      engineWithModel('Loading', 'meta-llama/Llama-3.1-8B-Instruct', 'c', 'meta-llama'),
      engineWithModel('Error', 'openai/gpt-oss', 'd', 'openai'),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('org:Qwen')
    expect(groups[0].count).toBe(1)
  })

  it('sorts groups by count desc, then label asc', () => {
    const groups = groupRunningByProvider([
      engineWithModel('Running', 'Qwen/Qwen2.5-7B', 'a', 'Qwen'),
      engineWithModel('Running', 'meta-llama/Llama-3.1-8B', 'b', 'meta-llama'),
      engineWithModel('Running', 'meta-llama/Llama-3.2-3B', 'c', 'meta-llama'),
      engineWithModel('Running', 'openai/gpt-oss-20b', 'd', 'openai'),
    ])
    expect(groups.map((g) => [g.label, g.count])).toEqual([
      ['meta-llama', 2],
      ['openai', 1],
      ['Qwen', 1],
    ])
  })

  it('labels an organization without an avatar as written, with no mark', () => {
    const groups = groupRunningByProvider([
      engineWithModel('Running', 'some-random-org/weird-model', 'a', 'some-random-org', null),
    ])
    expect(groups[0].label).toBe('some-random-org')
    expect(groups[0].logo).toBeNull()
  })

  it('groups by the org the backend reports, never by the served name', () => {
    // A served name with a `/` is not a repo: only `hf_org` says whose it is.
    const groups = groupRunningByProvider([
      engineWithModel('Running', 'team/alias', 'a', 'Qwen'),
    ])
    expect(groups[0].label).toBe('Qwen')
  })

  it('falls back to Unknown when the backend reports no org', () => {
    const groups = groupRunningByProvider([
      engineWithModel('Running', null, 'a'),
      engineWithModel('Running', 'llama-3.1-8b-instruct', 'b'),
      engineWithModel('Running', 'custom-org/llama-3b', 'c'),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('unknown')
    expect(groups[0].label).toBe('Unknown')
    expect(groups[0].logo).toBeNull()
    expect(groups[0].count).toBe(3)
  })
})

// An Ollama engine has no single model: it is grouped by the models it holds
// now, on the engine-level logo rule — one chip per engine, never a guess (#132).
describe('groupRunningByProvider with an Ollama engine', () => {
  const one = (engine: EngineSnapshot) => {
    const groups = groupRunningByProvider([engine])
    expect(groups).toHaveLength(1)
    return groups[0]
  }

  it('files an engine holding one model under its organization', () => {
    const group = one(ollamaEngine([HF_QWEN]))
    expect(group.key).toBe('org:Qwen')
    expect(group.label).toBe('Qwen')
    expect(group.logo?.url).toBe(QWEN_AVATAR)
  })

  it('files a library model under Unknown — tinyllama is not Meta’s', () => {
    const group = one(ollamaEngine([TINYLLAMA]))
    expect(group.key).toBe('unknown')
    expect(group.label).toBe('Unknown')
    expect(group.logo).toBeNull()
  })

  it('says an idle engine has no model loaded rather than an unknown provider', () => {
    const group = one(ollamaEngine([]))
    expect(group.label).toBe('No model loaded')
    expect(group.logo).toBeNull()
    expect(group.count).toBe(1)
  })

  it('counts an engine holding several models once, under no one provider', () => {
    const group = one(ollamaEngine([HF_QWEN, TINYLLAMA]))
    expect(group.label).toBe('Multi-model')
    expect(group.logo).toBeNull()
    expect(group.count).toBe(1)
  })

  it('groups it with single-model engines of the same organization', () => {
    const groups = groupRunningByProvider([
      engineWithModel('Running', 'Qwen/Qwen2.5-7B', 'a', 'Qwen'),
      ollamaEngine([HF_QWEN]),
      engineWithModel('Running', 'llama-3.1-8b-instruct', 'b'),
    ])
    expect(groups.map((g) => [g.label, g.count])).toEqual([
      ['Qwen', 2],
      ['Unknown', 1],
    ])
  })
})
