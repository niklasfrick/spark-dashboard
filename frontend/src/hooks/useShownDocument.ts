import { useEffect, useState } from 'react'
import { fetchStoredConfiguration, type StoredConfiguration } from '@/lib/dashboard/client'
import { loadDashboardConfiguration } from '@/lib/dashboard/load'
import type { DashboardDocument } from '@/lib/dashboard/schema'
import { useSite } from './useSite'

export type ShownDocument =
  | { status: 'loading' }
  | { status: 'shown'; document: DashboardDocument }
  /** What the operator arranged could not be had. */
  | { status: 'unavailable' }

/**
 * The document of a dashboard that is only shown, with nothing to change it by.
 *
 * Where none is stored it is the preset, as everywhere. One that cannot be read
 * is not replaced by the preset, as `useDashboardConfiguration` does for the
 * operator: the preset may show what the operator left out for visitors.
 */
export function useShownDocument(): ShownDocument {
  const { documentUrl } = useSite()
  const [shown, setShown] = useState<ShownDocument>({ status: 'loading' })

  useEffect(() => {
    let live = true
    void fetchStoredConfiguration(documentUrl).then((stored) => {
      if (live) setShown(read(stored))
    })
    return () => {
      live = false
    }
  }, [documentUrl])

  return shown
}

function read(stored: StoredConfiguration): ShownDocument {
  if (stored.status !== 'stored' && stored.status !== 'absent') return { status: 'unavailable' }
  const { document, fallback } = loadDashboardConfiguration(
    stored.status === 'stored' ? stored.body : null,
  )
  return fallback ? { status: 'unavailable' } : { status: 'shown', document }
}
