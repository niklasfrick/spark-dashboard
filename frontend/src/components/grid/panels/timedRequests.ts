import type { EngineSnapshot } from '@/types/metrics'

/**
 * How many of a Basalt engine's requests its latency figures cover, once some
 * are left out. Basalt counts raw completions but does not time them, so a
 * server that answers only those would otherwise show empty latencies beside a
 * climbing request total, with nothing to say why.
 */
export function timedRequests(engine: EngineSnapshot): { note: string; why: string } | null {
  const total = engine.metrics?.total_requests ?? 0
  const timed = engine.metrics?.e2e_buckets?.at(-1)?.cumulative_count ?? 0
  if (engine.engine_type !== 'Basalt' || timed >= total) return null
  return {
    note: `${timed} of ${total} timed`,
    why: 'Basalt does not time raw completions (/v1/completions and the KoboldCpp routes), so these figures leave them out',
  }
}
