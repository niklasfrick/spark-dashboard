import type { EngineMetrics, EngineSnapshot, MetricsSnapshot } from '@/types/metrics'
import { snapshotAt } from './snapshot'

/** What the public feed has where the private one has an engine's endpoint. */
export const ALIAS = 'engine-3fa9c1d0'
export const OTHER_ALIAS = 'engine-90b1e7f2'

/** A running engine that reports, as the public feed names it. */
export function publicEngine(
  endpoint = ALIAS,
  overrides: Partial<EngineSnapshot> = {},
): EngineSnapshot {
  return {
    engine_type: 'Vllm',
    endpoint,
    status: { type: 'Running' },
    model: {
      name: 'Qwen/Qwen3-8B',
      parameter_size: null,
      quantization: null,
      precision: null,
      tensor_type: null,
      model_type: null,
      pipeline_tag: null,
      hf_org: null,
      avatar_url: null,
    },
    metrics: {
      tokens_per_sec: 812,
      active_requests: 4,
      total_requests: 900,
      ttft_ms: 210,
      ttft_goodput_pct: 99,
    } as EngineMetrics,
    retained_since: 1_790_000_000,
    recent_requests: [],
    deployment_mode: 'Native',
    ...overrides,
  }
}

/** A snapshot of the public feed with these engines, `seconds` into it. */
export function publicSnapshot(
  engines: EngineSnapshot[],
  { seconds = 0, celsius = 40 }: { seconds?: number; celsius?: number } = {},
): MetricsSnapshot {
  const snapshot = snapshotAt(1_790_010_000_000 + seconds * 1000)
  return { ...snapshot, gpu: { ...snapshot.gpu, temperature_celsius: celsius }, engines }
}
