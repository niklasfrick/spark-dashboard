/**
 * Asking the server to reset one model's retention (ADR-0005).
 */

import type { EngineSnapshot } from '@/types/metrics'

export const RETENTION_URL = '/api/retention'

/** The model a reset zeroes, named the way its engine snapshot names it: the
 *  snapshot's engine type, endpoint and model are the retention key. */
export type RetentionTarget = Pick<EngineSnapshot, 'engine_type' | 'endpoint' | 'model'>

/** How a retention reset ended. */
export type RetentionResetOutcome =
  /** Zeroed and stored. The next snapshot carries the new `retained_since`. */
  | 'reset'
  /** This instance cannot write at all; no retry will change that. */
  | 'read-only'
  /** The server did not confirm a stored reset — a write that failed, a
   *  dropped connection. A reset is idempotent, so retrying is safe. */
  | 'failed'

/** Resets one model's retention. Never throws. */
export async function resetRetention(target: RetentionTarget): Promise<RetentionResetOutcome> {
  const query = new URLSearchParams({
    engine_type: target.engine_type,
    endpoint: target.endpoint,
  })
  if (target.model) query.set('model', target.model.name)

  let response: Response
  try {
    response = await fetch(`${RETENTION_URL}?${query}`, { method: 'DELETE' })
  } catch {
    return 'failed'
  }

  if (response.ok) return 'reset'
  if (response.status === 503) return 'read-only'
  return 'failed'
}
