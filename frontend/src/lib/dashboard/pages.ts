/**
 * The page list an operator keeps by hand: making a page, naming it, putting
 * it in order, and throwing one away.
 *
 * Pages are how one dashboard holds more than one arrangement — a training view
 * and an idle health view, kept side by side instead of one being chosen
 * permanently. Everything here is pure, and every function is a **replacement**:
 * a document in, a document out, with the pages that were not touched kept by
 * identity.
 *
 * Unlike a panel edit, a page edit is not part of an edit session. Creating,
 * renaming and deleting are each a deliberate, named request rather than a
 * side effect of dragging, so they are written when they are made — see
 * `GridPageContent`, which is where that decision is carried out.
 *
 * Two invariants live here rather than in the UI, because they are properties of
 * the document and every future caller needs them:
 *
 * - **A page id is never reused.** It is what a page's URL is built from, so two
 *   pages sharing one would be two pages at one address.
 * - **The last page cannot be deleted.** A document with no pages has nothing to
 *   render; starting over is what a reset is for, and it asks first.
 */

import { pageSlug } from './routes'
import type { PageSource } from './pageSource'
import type { DashboardDocument, DashboardPage, DashboardPanel } from './schema'
import type { StartingLayout } from './startingLayouts'

/** A page was made; `pageId` is the one to navigate to. */
export interface AddPageOutcome {
  document: DashboardDocument
  pageId: string
}

/**
 * The document with one more page at the end, empty.
 *
 * Empty unless the operator asks otherwise: a new page usually exists because
 * the preset's arrangement is not the one wanted, so filling it with the
 * preset's panels would be work to undo. The operator lands on it and adds what
 * they came for. Starting from a built-in arrangement instead is a choice made
 * by name, and is `addPageFrom`.
 *
 * `name` is optional. A blank one gets the automatic name, `newPageName`.
 */
export function addPage(document: DashboardDocument, name?: string): AddPageOutcome {
  return appended(document, name?.trim() || newPageName(document.pages, null), [])
}

/**
 * The document with one more page at the end, holding a fresh copy of a
 * starting layout's panels.
 *
 * Named as the operator typed it, or, with no name given, after the layout, so
 * the tab says what the operator asked for. Once made it is a page like any
 * other: nothing ties it back to the layout, and no other page changes.
 */
export function addPageFrom(
  document: DashboardDocument,
  layout: StartingLayout,
  name?: string,
): AddPageOutcome {
  return appended(document, name?.trim() || newPageName(document.pages, layout), layout.panels())
}

/**
 * What a new page is called when the operator names nothing: the layout's name
 * for a page from a starting layout, its position for an empty one. Numbered or
 * skipped past when a page already has it, because two identically named tabs
 * are indistinguishable — and also when a page already has the **id** it would
 * slug to. A page renamed after birth keeps its old id, and an automatic name
 * that collided with it would get a suffixed id the name does not read as:
 * "Standard 2" at `/pages/standard-2-2`.
 */
export function newPageName(
  pages: readonly DashboardPage[],
  layout: StartingLayout | null,
): string {
  return layout ? unusedNameFrom(pages, layout.name) : unusedPageName(pages)
}

function appended(
  document: DashboardDocument,
  name: string,
  panels: DashboardPanel[],
): AddPageOutcome {
  const pageId = unusedPageId(document.pages, name)

  return {
    pageId,
    document: { ...document, pages: [...document.pages, { id: pageId, name, panels }] },
  }
}

/**
 * The document with one page renamed. The **id is untouched**, which is the
 * whole reason it is separate from the name: a kiosk browser pointed at the page
 * comes back to it after the rename.
 *
 * A blank name is refused rather than stored. There is nothing to click on a tab
 * with no name, and unlike a panel title — which falls back to its type's
 * default — a page has no second name to fall back to.
 */
export function renamePage(
  document: DashboardDocument,
  pageId: string,
  name: string,
): DashboardDocument {
  const trimmed = name.trim()
  const page = document.pages.find((candidate) => candidate.id === pageId)
  if (!page || trimmed.length === 0 || trimmed === page.name) return document

  return {
    ...document,
    pages: document.pages.map((candidate) =>
      candidate.id === pageId ? { ...candidate, name: trimmed } : candidate,
    ),
  }
}

/**
 * The document with one page's source replaced — what it shows by default: one
 * model, all of them combined, or (with `null`) back to automatic.
 *
 * A page edit like renaming, not a layout edit: choosing what a page shows is
 * already the deliberate, named request that an edit session exists to
 * distinguish a drag from, so the caller writes it when it is made.
 *
 * Null **removes** the field rather than storing a sentinel, because absent is
 * what "never configured" looks like everywhere else in the document.
 */
export function setPageSource(
  document: DashboardDocument,
  pageId: string,
  source: PageSource | null,
): DashboardDocument {
  const page = document.pages.find((candidate) => candidate.id === pageId)
  if (!page || sameSource(page.source, source ?? undefined)) return document

  return {
    ...document,
    pages: document.pages.map((candidate) => {
      if (candidate.id !== pageId) return candidate
      if (source === null) {
        const cleared = { ...candidate }
        delete cleared.source
        return cleared
      }
      return { ...candidate, source }
    }),
  }
}

function sameSource(a: PageSource | undefined, b: PageSource | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  if (a.kind !== b.kind) return false
  return a.kind !== 'engine' || b.kind !== 'engine' || a.endpoint === b.endpoint
}

/** Which way along the tab strip a page moves. */
export type PageDirection = 'left' | 'right'

/**
 * The document with one page swapped with its neighbour, or the same document
 * back when there is no neighbour that way. Order is the only thing it changes:
 * the id, and so the URL, goes with the page.
 *
 * Order matters beyond looks, because the first page is what the root shows to
 * a browser that remembers no page of its own.
 */
export function movePage(
  document: DashboardDocument,
  pageId: string,
  direction: PageDirection,
): DashboardDocument {
  const from = document.pages.findIndex((page) => page.id === pageId)
  const to = from + (direction === 'left' ? -1 : 1)
  if (from < 0 || to < 0 || to >= document.pages.length) return document

  const pages = [...document.pages]
  ;[pages[from], pages[to]] = [pages[to], pages[from]]
  return { ...document, pages }
}

/** What became of a request to delete a page. */
export type RemovePageOutcome =
  | {
      status: 'removed'
      document: DashboardDocument
      /** The page to show next — the neighbour of the one that went. */
      nextPageId: string
    }
  /** The only page there is. Deleting it would leave nothing to render. */
  | { status: 'last-page' }

/**
 * The document without one page, and where the operator goes instead.
 *
 * The page before it, or the one after when the first page went. Somewhere
 * concrete either way: dropping the operator on a URL that names nothing would
 * turn a delete into an error page.
 */
export function removePage(document: DashboardDocument, pageId: string): RemovePageOutcome {
  if (document.pages.length <= 1) return { status: 'last-page' }

  const position = document.pages.findIndex((page) => page.id === pageId)
  const pages = document.pages.filter((page) => page.id !== pageId)
  // Below zero is a page the document never had; the first remaining page is as
  // good an answer as any, and better than none.
  const neighbour = pages[Math.max(0, position - 1)] ?? pages[0]

  return { status: 'removed', document: { ...document, pages }, nextPageId: neighbour.id }
}

/** Whether deleting is available at all, so the control can say why it is not. */
export function canRemovePage(document: DashboardDocument): boolean {
  return document.pages.length > 1
}

/**
 * A name nothing else holds, following the numbering the schema itself uses for
 * a page that arrived without one. It starts past the end of the list, so the
 * name usually matches the tab's position — and it skips anything taken, because
 * two identically named tabs are indistinguishable to the operator clicking one.
 */
function unusedPageName(pages: readonly DashboardPage[]): string {
  const taken = takenNames(pages)

  for (let position = pages.length + 1; ; position++) {
    const candidate = `Page ${position}`
    if (!taken(candidate)) return candidate
  }
}

/**
 * `base` when no page is called that, else the first of "base 2", "base 3", …
 * that is free — the numbering a second copy of anything gets.
 */
function unusedNameFrom(pages: readonly DashboardPage[], base: string): string {
  const taken = takenNames(pages)
  if (!taken(base)) return base

  for (let copy = 2; ; copy++) {
    const candidate = `${base} ${copy}`
    if (!taken(candidate)) return candidate
  }
}

/**
 * Whether an automatic name is already spoken for: a tab is called that, or a
 * page already holds the id it would become, so the new page's id would not
 * read as its name.
 */
function takenNames(pages: readonly DashboardPage[]): (name: string) => boolean {
  const names = new Set(pages.map((page) => page.name))
  const ids = new Set(pages.map((page) => page.id))
  return (name) => names.has(name) || ids.has(idBase(name))
}

/**
 * An id nothing else holds, derived from the name so the URL reads as the page
 * did when it was made — the preset's own `overview` is the same shape.
 *
 * It is derived **once, at creation**, and never again: from here on the id and
 * the name are independent, which is what lets the URL survive a rename.
 */
function unusedPageId(pages: readonly DashboardPage[], name: string): string {
  const taken = new Set(pages.map((page) => page.id))
  const base = idBase(name)
  if (!taken.has(base)) return base

  for (let suffix = 2; ; suffix++) {
    const candidate = `${base}-${suffix}`
    if (!taken.has(candidate)) return candidate
  }
}

/** The id a name becomes before any suffix. */
function idBase(name: string): string {
  // A name of nothing but punctuation slugs to nothing, and every page still
  // needs an address.
  return pageSlug(name) || 'page'
}
