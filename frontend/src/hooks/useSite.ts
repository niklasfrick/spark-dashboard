import { createContext, useContext } from 'react'
import { PRIVATE_SITE, type DashboardSite } from '@/lib/site'

/** Exported for whoever chooses the site. Read it through `useSite`. */
export const SiteContext = createContext<DashboardSite>(PRIVATE_SITE)

export function useSite(): DashboardSite {
  return useContext(SiteContext)
}
