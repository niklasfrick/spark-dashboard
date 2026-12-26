import { useCallback, useState } from 'react'
import { DEFAULT_SLO, type SloThresholds } from '@/lib/slo'

const STORAGE_PREFIX = 'spark-dashboard:slo'

/**
 * Build the localStorage key for an engine+model pair. Returns `null` when
 * there is no engine or no model loaded — there is nothing to scope per-model
 * settings to in that case, so the hook stays read-only with the defaults.
 */
function storageKey(engineKey: string | null, modelName: string | null): string | null {
  if (!engineKey || !modelName) return null
  return `${STORAGE_PREFIX}:${engineKey}:${modelName}`
}

/**
 * Validate a parsed JSON blob from localStorage. Discards anything that
 * isn't positive finite numbers for the core three thresholds — protects
 * against partial writes, shape drift across releases, and user tampering.
 *
 * `tpotMs` was added after the original three; blobs persisted before it
 * existed have no `tpotMs`. Treat a missing value as "use the default" so
 * pre-existing customized TTFT/ITL/E2E settings survive the upgrade.
 * Only an *explicitly present but invalid* `tpotMs` rejects the blob.
 */
function parseStored(raw: string | null): SloThresholds | null {
  if (raw === null) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  const ttftMs = candidate.ttftMs
  const itlMs = candidate.itlMs
  const e2eMs = candidate.e2eMs
  if (
    typeof ttftMs !== 'number' || !Number.isFinite(ttftMs) || ttftMs <= 0 ||
    typeof itlMs !== 'number' || !Number.isFinite(itlMs) || itlMs <= 0 ||
    typeof e2eMs !== 'number' || !Number.isFinite(e2eMs) || e2eMs <= 0
  ) {
    return null
  }
  const rawTpot = candidate.tpotMs
  let tpotMs = DEFAULT_SLO.tpotMs
  if (rawTpot !== undefined) {
    if (typeof rawTpot !== 'number' || !Number.isFinite(rawTpot) || rawTpot <= 0) {
      return null
    }
    tpotMs = rawTpot
  }
  return { ttftMs, itlMs, e2eMs, tpotMs }
}

function readFromStorage(key: string | null): SloThresholds | null {
  if (key === null || typeof window === 'undefined') return null
  try {
    return parseStored(window.localStorage.getItem(key))
  } catch {
    return null
  }
}

/** The thresholds in force for a model, for a reader that is not the panel they
 *  are set in. */
export function storedSlo(engineKey: string | null, modelName: string | null): SloThresholds {
  return readFromStorage(storageKey(engineKey, modelName)) ?? DEFAULT_SLO
}

/**
 * Per-model SLO threshold state, kept in localStorage on the same pattern as
 * the latency mode beside it. When there is no engine, or it has no loaded
 * model, returns the defaults and a no-op setter — nothing to persist.
 *
 * A null engine key is how a panel calls this before it knows whether its
 * binding resolved: the hook has to run above that early return, so "no engine
 * yet" needs to be sayable rather than stood in for.
 */
export function useSloSettings(engineKey: string | null, modelName: string | null): {
  thresholds: SloThresholds
  setThresholds: (next: SloThresholds) => void
  reset: () => void
  isCustomized: boolean
} {
  const key = storageKey(engineKey, modelName)
  const [thresholds, setThresholdsState] = useState<SloThresholds>(() => {
    return readFromStorage(key) ?? DEFAULT_SLO
  })

  // When the engine/model identity changes (e.g. user switches tabs to a
  // different served model in the same browser session), reload the value for
  // that key. Without this the hook would stick to whatever was loaded on
  // first mount. Done during render rather than in an effect: the thresholds
  // are derived from `key`, and re-deriving in an effect would render one
  // frame of the previous model's thresholds before correcting itself.
  const [prevKey, setPrevKey] = useState(key)
  if (prevKey !== key) {
    setPrevKey(key)
    setThresholdsState(readFromStorage(key) ?? DEFAULT_SLO)
  }

  const setThresholds = useCallback(
    (next: SloThresholds) => {
      setThresholdsState(next)
      if (key === null || typeof window === 'undefined') return
      try {
        window.localStorage.setItem(key, JSON.stringify(next))
      } catch {
        // ignore storage errors (private mode, quota, etc.)
      }
    },
    [key],
  )

  const reset = useCallback(() => {
    setThresholdsState(DEFAULT_SLO)
    if (key === null || typeof window === 'undefined') return
    try {
      window.localStorage.removeItem(key)
    } catch {
      // ignore storage errors (private mode, quota, etc.)
    }
  }, [key])

  const isCustomized =
    thresholds.ttftMs !== DEFAULT_SLO.ttftMs ||
    thresholds.itlMs !== DEFAULT_SLO.itlMs ||
    thresholds.e2eMs !== DEFAULT_SLO.e2eMs ||
    thresholds.tpotMs !== DEFAULT_SLO.tpotMs

  return { thresholds, setThresholds, reset, isCustomized }
}
