import { useState } from 'react'
import { navigateTo, replacePath } from '@/hooks/useRoute'
import type { ResetOutcome, SaveOutcome } from '@/lib/dashboard/client'
import {
  addPage,
  addPageFrom,
  removePage,
  renamePage,
  movePage,
  setPageSource,
  type PageDirection,
} from '@/lib/dashboard/pages'
import type { DashboardColors } from '@/lib/dashboard/colors'
import type { PageSource } from '@/lib/dashboard/pageSource'
import { defaultDashboardDocument } from '@/lib/dashboard/preset'
import { pagePath } from '@/lib/dashboard/routes'
import type { DashboardDocument } from '@/lib/dashboard/schema'
import type { StartingLayout } from '@/lib/dashboard/startingLayouts'
import { useSite } from './useSite'

/**
 * Every write an operator can make outside an edit session. Each resolves to
 * whether the server took it, so the control that asked can close over a success
 * and stay open over a failure.
 */
export interface PageActions {
  /** A page write is in flight. A second one would race it. */
  busy: boolean
  /**
   * A page from a starting layout, or an empty one for null. A blank name
   * takes the automatic one (`newPageName`). Lands on the page once stored.
   */
  create: (layout: StartingLayout | null, name: string) => Promise<boolean>
  rename: (name: string) => Promise<boolean>
  /** What the page's following panels show. Null puts it back on automatic. */
  setSource: (source: PageSource | null) => Promise<boolean>
  /** Swaps the page with its neighbour. The address stays, since the id goes with the page. */
  move: (direction: PageDirection) => Promise<boolean>
  remove:() => Promise<boolean>
  /** The colors of the whole dashboard, every page included. */
  setColors: (colors: DashboardColors) => Promise<boolean>
  resetEverything: () => Promise<boolean>
}

/**
 * The page writes, for the page in view, and where each one leaves the operator.
 *
 * Each is **written immediately** (see `lib/dashboard/pages`). Navigation and
 * persistence sit together because a page that is created and not navigated to
 * is invisible, and one navigated to before the write lands would 404 on a
 * reload.
 *
 * **Nothing moves until the write is accepted.** A failed save leaves the
 * operator on the page they were on, looking at the banner the save path already
 * raises, rather than at a page that does not exist on the server.
 */
export function usePageActions(
  document: DashboardDocument | null,
  pageId: string | undefined,
  save: (document: DashboardDocument) => Promise<SaveOutcome['status']>,
  reset: () => Promise<ResetOutcome['status']>,
): PageActions {
  const { basePath } = useSite()
  // One lock for every page write. The loser of a race would be written from a
  // document that never had the winner's change.
  const [busy, setBusy] = useState(false)

  async function run(work: (document: DashboardDocument) => Promise<boolean>): Promise<boolean> {
    if (busy || !document) return false
    setBusy(true)
    try {
      return await work(document)
    } finally {
      setBusy(false)
    }
  }

  /** Writes `next`, then goes to its page `target`. Replacing keeps back from undoing a rename. */
  async function saveAndGo(
    next: DashboardDocument,
    target: string,
    replace = false,
  ): Promise<boolean> {
    if ((await save(next)) !== 'saved') return false
    const landing = next.pages.find((candidate) => candidate.id === target)
    if (landing) (replace ? replacePath : navigateTo)(pagePath(landing, basePath))
    return true
  }

  return {
    busy,
    create: (layout, name) =>
      run((current) => {
        const { document: next, pageId: created } = layout
          ? addPageFrom(current, layout, name)
          : addPage(current, name)
        return saveAndGo(next, created)
      }),
    rename: (name) =>
      run(async (current) => {
        if (!pageId) return false
        const next = renamePage(current, pageId, name)
        if (next === current) return false
        // The page has not changed, only the slug that describes it.
        return saveAndGo(next, pageId, true)
      }),
    setSource: (source) =>
      run(async (current) =>
        pageId ? (await save(setPageSource(current, pageId, source))) === 'saved' : false,
      ),
    move: (direction) =>
      run(async (current) => {
        if (!pageId) return false
        const next = movePage(current, pageId, direction)
        return next !== current && (await save(next)) === 'saved'
      }),
    remove: () =>
      run(async (current) => {
        if (!pageId) return false
        const outcome = removePage(current, pageId)
        if (outcome.status !== 'removed') return false
        return saveAndGo(outcome.document, outcome.nextPageId)
      }),
    setColors: (colors) =>
      run(async (current) => (await save({ ...current, colors })) === 'saved'),
    resetEverything: () =>
      run(async () => {
        if ((await reset()) !== 'reset') return false
        // The stored document is gone, so what renders now is the preset, and
        // the page the operator was on is very likely not one of its pages.
        const first = defaultDashboardDocument().pages[0]
        if (first) navigateTo(pagePath(first, basePath))
        return true
      }),
  }
}
