/**
 * Which dashboard this page is, and everything that is different about it. One
 * of these is chosen when the page opens and never changes after that. Read it
 * through `useSite`.
 */
export interface DashboardSite {
  name: 'private' | 'public-viewer'
  /** What the browser's tab says. */
  title: string
  /** What stands in front of every page's address. */
  basePath: string
  /** Where its stored document is. */
  documentUrl: string
  /** Where its metrics come from, as a path on this host. */
  feedPath: string
  /** What the names of the settings this browser keeps for it start with. The
   *  theme is not one of them: it holds for every dashboard on this address. */
  storagePrefix: string
  /**
   * Whether the feed names an engine by its endpoint. The public one has an
   * alias in its place, so nothing can be asked of the server about one engine:
   * neither for its logs nor to reset its retention.
   */
  namesEndpoints: boolean
  reader: Reader
}

/** Whom the page speaks to. How to set something up or put it right is only for
 *  the operator to know. */
export type Reader = 'operator' | 'visitor'

export const PRIVATE_SITE: DashboardSite = {
  name: 'private',
  title: 'Spark Dashboard',
  basePath: '',
  documentUrl: '/api/dashboard',
  feedPath: '/ws',
  storagePrefix: 'spark-dashboard',
  namesEndpoints: true,
  reader: 'operator',
}

/** What visitors of the public address see. That address serves its own document
 *  and its own feed under the paths the private one has for others. */
export const PUBLIC_VIEWER_SITE: DashboardSite = {
  name: 'public-viewer',
  title: 'Spark Dashboard',
  basePath: '',
  documentUrl: '/api/dashboard',
  feedPath: '/ws',
  storagePrefix: 'spark-dashboard',
  namesEndpoints: false,
  reader: 'visitor',
}

/** The `<meta>` of index.html that names the address it was served from. */
export const SITE_MARKER = 'spark-dashboard-site'

/** The site for what the marker says. Only `private` gets a page that can write,
 *  so a marker nobody knows shows a dashboard and changes none. */
export function chooseSite(marker: string | undefined): DashboardSite {
  return marker === 'private' ? PRIVATE_SITE : PUBLIC_VIEWER_SITE
}
