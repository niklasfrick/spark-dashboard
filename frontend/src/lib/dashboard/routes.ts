/**
 * The dashboard's URLs: which view a path names, and what a page's URL is.
 *
 * Routing is history-based and deliberately minimal — the requirement is
 * rendering one of N pages, not nested routes or data loading, so this is a
 * pair of pure functions rather than a routing framework. The private address
 * serves the app shell for every unmatched path. The public one names the shapes
 * below in `src/public/mod.rs`, and answers any other with a 404.
 *
 * A page URL is `/pages/<id>` or `/pages/<id>/<slug>`. **Only the id
 * matches.** The slug is derived from the page's name purely so the URL reads
 * like something — it is ignored on the way in, which is what keeps a kiosk
 * bookmark working after the page is renamed.
 *
 * Every path that names nothing is the root, exactly as the whole site rendered
 * the dashboard before these routes existed.
 *
 * All of it stands behind the base path of the site (`lib/site`), which no
 * caller can leave out: without it a link would lead to another dashboard.
 *
 * The root is a route of its own rather than a redirect to a page's URL. An
 * operator who bookmarked `/` asked for "this dashboard", not for one page — so
 * the root returns to the page this browser last opened, or the first page when
 * there is none, and only a `/pages/` URL pins one.
 */

import type { DashboardPage } from './schema'

export type Route =
  /** The root: the page this browser last opened, else the first page. */
  | { kind: 'root' }
  /** One grid page, named by its stable id. */
  | { kind: 'page'; pageId: string }

/** The view a browser path names on the site at `basePath`. */
export function parseRoute(pathname: string, basePath: string): Route {
  if (!pathname.startsWith(`${basePath}/`)) return { kind: 'root' }
  const segments = pathname.slice(basePath.length).split('/').filter(Boolean)

  if (segments[0] === 'pages' && segments[1]) {
    return { kind: 'page', pageId: decodeSegment(segments[1]) }
  }

  return { kind: 'root' }
}

/** A stray `%` makes `decodeURIComponent` throw, and no link here has one. Such
 *  an id is taken as it stands, so that the message for a missing page shows it. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * The canonical URL of a page. The slug is omitted when it adds nothing —
 * empty, or already what the id says.
 */
export function pagePath(page: Pick<DashboardPage, 'id' | 'name'>, basePath: string): string {
  const base = `${basePath}/pages/${encodeURIComponent(page.id)}`
  const slug = pageSlug(page.name)
  return slug && slug !== page.id ? `${base}/${slug}` : base
}

/**
 * A page name reduced to something that can sit in a URL: lowercased, runs of
 * anything but letters and digits collapsed to single dashes. Empty when the
 * name has nothing usable in it, and the URL is just the id.
 */
export function pageSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
}
