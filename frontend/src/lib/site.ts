/**
 * Which dashboard this page is, and everything that is different about it. One
 * of these is chosen when the page opens and never changes after that. Read it
 * through `useSite`.
 */
export interface DashboardSite {
  name: 'private' | 'public-editor' | 'public-viewer'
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
  /** The last word before a page or the whole document is deleted. Null where
   *  nothing can be. */
  deleteWarning: string | null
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
  deleteWarning: 'This cannot be undone.',
}

/** Where the operator changes the dashboard visitors see. It is on the private
 *  address, so its paths and its settings stand beside the private one's. */
export const PUBLIC_EDITOR_SITE: DashboardSite = {
  name: 'public-editor',
  title: 'Edit public dashboard',
  basePath: '/public',
  documentUrl: '/api/public-dashboard',
  feedPath: '/ws/public',
  storagePrefix: 'spark-dashboard:public',
  namesEndpoints: false,
  reader: 'operator',
  deleteWarning: 'This changes the public dashboard and cannot be undone.',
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
  deleteWarning: null,
}

/** The `<meta>` of index.html that names the address it was served from. */
export const SITE_MARKER = 'spark-dashboard-site'

/** The site for what the marker says and the path the page was opened at. Only
 *  `private` gets a page that can write, so a marker nobody knows shows a
 *  dashboard and changes none. */
export function chooseSite(marker: string | undefined, pathname: string): DashboardSite {
  if (marker !== 'private') return PUBLIC_VIEWER_SITE
  const { basePath } = PUBLIC_EDITOR_SITE
  return pathname === basePath || pathname.startsWith(`${basePath}/`)
    ? PUBLIC_EDITOR_SITE
    : PRIVATE_SITE
}
