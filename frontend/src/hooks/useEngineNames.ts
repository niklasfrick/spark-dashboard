import { useMemo } from 'react'
import { engineNames, type EngineNames } from '@/lib/engineNames'
import { useLatestSnapshot } from './useMetricsStore'
import { useSite } from './useSite'

/** How this dashboard names the engines there are now. */
export function useEngineNames(): EngineNames {
  const engines = useLatestSnapshot()?.engines
  const { namesEndpoints } = useSite()
  return useMemo(() => engineNames(engines ?? [], namesEndpoints), [engines, namesEndpoints])
}
