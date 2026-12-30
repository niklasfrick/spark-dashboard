import { useSyncExternalStore } from 'react'
import { parseLatencyMode, serializeLatencyMode, type LatencyMode } from '@/lib/latencyMode'
import { siteSetting } from '@/lib/storedSetting'
import { useSite } from './useSite'

const settingOf = siteSetting('latency-mode', parseLatencyMode, serializeLatencyMode)

/**
 * Which latency statistic the dashboard shows — average, or one of the
 * histogram percentiles.
 *
 * One setting for the whole dashboard, not per panel: comparing a p95 tile
 * against an average one is how a tail-latency problem gets misread, so
 * choosing p95 in one panel moves every other panel with it. Stored under the
 * key the pre-grid dashboard has always used, so the setting survives the
 * cutover.
 */
export function useLatencyMode(): [LatencyMode, (next: LatencyMode) => void] {
  const setting = settingOf(useSite())
  return [useSyncExternalStore(setting.subscribe, setting.read), setting.choose]
}
