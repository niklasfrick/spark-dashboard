import { useEffect, useState } from 'react'

const LAST_PAGE_STORAGE_KEY = 'spark-dashboard:last-page'

/**
 * The id of the page this browser last opened by its URL, and the means to
 * record the one it is on now.
 *
 * `viewing` is the page a `/pages/<id>` URL resolved to, or null at the root
 * and on a URL naming no page. Only a resolved page is recorded, so a browser
 * that has only ever been at the root stores nothing, and a deleted page's URL
 * never becomes what the root returns to.
 *
 * Per browser, not per instance: the server has no notion of who is looking,
 * and writing to the shared document on every tab click would change the
 * dashboard for everyone. Storage is read once on mount; this subscribes to
 * nothing, so the shell still does not render per snapshot.
 */
export function useLastViewedPage(viewing: string | null): string | null {
  const [lastViewed, setLastViewed] = useState(readLastViewedPage)
  // Adjusted during render rather than in the effect, so the root never shows
  // one stale frame after back-navigating from a page.
  if (viewing !== null && viewing !== lastViewed) setLastViewed(viewing)

  useEffect(() => {
    if (viewing === null) return
    try {
      window.localStorage.setItem(LAST_PAGE_STORAGE_KEY, viewing)
    } catch {
      // Storage errors (private mode, quota) cost the page its persistence,
      // not its effect: the root still returns to it for this session.
    }
  }, [viewing])

  return lastViewed
}

function readLastViewedPage(): string | null {
  try {
    return window.localStorage.getItem(LAST_PAGE_STORAGE_KEY) || null
  } catch {
    return null
  }
}
