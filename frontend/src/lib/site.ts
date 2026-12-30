/**
 * Which dashboard this page is, and everything that is different about it. One
 * of these is chosen when the page opens and never changes after that. Read it
 * through `useSite`.
 */
export interface DashboardSite {
  /** What stands in front of every page's address. */
  basePath: string
  /** Where its stored document is. */
  documentUrl: string
  /** Where its metrics come from, as a path on this host. */
  feedPath: string
  /** What the names of the settings this browser keeps for it start with. The
   *  theme is not one of them: it holds for every dashboard on this address. */
  storagePrefix: string
}

export const PRIVATE_SITE: DashboardSite = {
  basePath: '',
  documentUrl: '/api/dashboard',
  feedPath: '/ws',
  storagePrefix: 'spark-dashboard',
}
