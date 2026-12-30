import type { DashboardDocument, DashboardPage } from '@/lib/dashboard/schema'
import { useLastViewedPage } from './useLastViewedPage'

/**
 * The page to show. Undefined where the address names a page the document does
 * not have, and until there is a document.
 *
 * A null `pageId` is the root URL, which pins no page: see
 * `lib/dashboard/routes`. It returns to the page this browser last opened while
 * the document still has it, and otherwise follows the page list. There is
 * always a first page to follow: a stored document with no pages is not
 * something an operator can be shown, so the loader resolves that to the preset
 * before it reaches here.
 */
export function useViewedPage(
  document: DashboardDocument | null,
  pageId: string | null,
): DashboardPage | undefined {
  const pinned = findPage(document, pageId)
  const lastViewed = useLastViewedPage(pinned?.id ?? null)
  return pageId === null ? (findPage(document, lastViewed) ?? document?.pages[0]) : pinned
}

function findPage(
  document: DashboardDocument | null,
  pageId: string | null,
): DashboardPage | undefined {
  return document?.pages.find((candidate) => candidate.id === pageId)
}
