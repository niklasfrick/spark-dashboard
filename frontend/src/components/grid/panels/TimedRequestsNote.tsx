import type { EngineSnapshot } from '@/types/metrics'

/**
 * How many of a Basalt engine's requests its latency figures cover, shown
 * once some are left out. Basalt counts raw completions but does not time
 * them, so a server that answers only those would otherwise show empty
 * latencies beside a climbing request total, with nothing to say why.
 */
export function TimedRequestsNote({ engine }: { engine: EngineSnapshot | null }) {
  const total = engine?.metrics?.total_requests ?? 0
  const timed = engine?.metrics?.e2e_buckets?.at(-1)?.cumulative_count ?? 0
  if (engine?.engine_type !== 'Basalt' || timed >= total) return null
  return (
    <span
      // In a narrow panel the engine's name gives way first: it has a tooltip.
      className="shrink-[0.01] overflow-hidden whitespace-nowrap text-[10px] font-medium text-zinc-500"
      title="Basalt does not time raw completions (/v1/completions and the KoboldCpp routes), so these figures leave them out"
    >
      {timed} of {total} timed
    </span>
  )
}
