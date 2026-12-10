import { describe, expect, it } from 'vitest'
import {
  addPage,
  addPageFrom,
  movePage,
  newPageName,
  removePage,
  renamePage,
  setPageSource,
} from './pages'
import { ALL_MODELS } from './pageSource'
import { DASHBOARD_SCHEMA_VERSION, type DashboardDocument, type DashboardPage } from './schema'
import { STANDARD_LAYOUT } from './startingLayouts'

function documentOf(...pages: Array<Partial<DashboardPage>>): DashboardDocument {
  return {
    version: DASHBOARD_SCHEMA_VERSION,
    pages: pages.map((page, index) => ({
      id: page.id ?? `page-${index + 1}`,
      name: page.name ?? `Page ${index + 1}`,
      ...(page.source === undefined ? {} : { source: page.source }),
      panels: page.panels ?? [],
    })),
  }
}

const names = (document: DashboardDocument) => document.pages.map((page) => page.name)
const ids = (document: DashboardDocument) => document.pages.map((page) => page.id)

describe('addPage', () => {
  it('appends an empty page, so the operator drops straight into an edit session on it', () => {
    const outcome = addPage(documentOf({ id: 'overview', name: 'Overview' }))

    expect(outcome.document.pages).toHaveLength(2)
    expect(outcome.document.pages[1]?.panels).toEqual([])
    expect(outcome.document.pages[1]?.id).toBe(outcome.pageId)
  })

  it('names the page after its position, which is what the schema calls an unnamed one', () => {
    const outcome = addPage(documentOf({ id: 'overview', name: 'Overview' }))

    expect(names(outcome.document)).toEqual(['Overview', 'Page 2'])
  })

  it('skips a positional name the operator already used, rather than making two “Page 2” tabs', () => {
    const outcome = addPage(documentOf({ name: 'Overview' }, { name: 'Page 3' }))

    expect(names(outcome.document)).toEqual(['Overview', 'Page 3', 'Page 4'])
  })

  it('derives the id from the name, so the URL reads as the page did when it was made', () => {
    const outcome = addPage(documentOf({ id: 'overview', name: 'Overview' }), 'Training View')

    expect(outcome.pageId).toBe('training-view')
    expect(names(outcome.document)).toEqual(['Overview', 'Training View'])
  })

  it('never reuses an id, because two pages on one id is two pages at one URL', () => {
    const outcome = addPage(documentOf({ id: 'training-view', name: 'Training View' }), 'Training View')

    expect(outcome.pageId).toBe('training-view-2')
    expect(ids(outcome.document)).toEqual(['training-view', 'training-view-2'])
  })

  it('falls back to a positional id when the name has nothing a URL can carry', () => {
    const outcome = addPage(documentOf({ id: 'overview' }), '???')

    expect(outcome.pageId).toBe('page')
    expect(outcome.document.pages[1]?.name).toBe('???')
  })

  it('leaves the other pages untouched, panels and all', () => {
    const before = documentOf({ id: 'overview', name: 'Overview' })
    const outcome = addPage(before)

    expect(outcome.document.pages[0]).toBe(before.pages[0])
    expect(outcome.document.version).toBe(before.version)
  })
})

describe('newPageName', () => {
  it('is the layout’s name for a page from a layout, numbered when taken', () => {
    expect(newPageName(documentOf({ name: 'Overview' }).pages, STANDARD_LAYOUT)).toBe('Standard')
    expect(newPageName(documentOf({ name: 'Standard' }).pages, STANDARD_LAYOUT)).toBe('Standard 2')
  })

  it('is the position for an empty page', () => {
    expect(newPageName(documentOf({ name: 'Overview' }).pages, null)).toBe('Page 2')
  })

  it('skips a number whose id a renamed page kept, so the id reads as the name', () => {
    // Found live: "Standard 2" was renamed to "asdf" and kept `standard-2`, so
    // the next automatic "Standard 2" landed at /pages/standard-2-2/standard-2.
    const before = documentOf(
      { id: 'overview', name: 'Overview' },
      { id: 'standard', name: 'Standard' },
      { id: 'standard-2', name: 'asdf' },
    )

    expect(newPageName(before.pages, STANDARD_LAYOUT)).toBe('Standard 3')
    const outcome = addPageFrom(before, STANDARD_LAYOUT)
    expect(outcome.pageId).toBe('standard-3')
    expect(outcome.document.pages[3]?.name).toBe('Standard 3')
  })

  it('skips a position whose id a renamed page kept', () => {
    const before = documentOf({ id: 'overview', name: 'Overview' }, { id: 'page-3', name: 'Logs' })

    expect(newPageName(before.pages, null)).toBe('Page 4')
    expect(addPage(before).pageId).toBe('page-4')
  })

  it('leaves a typed name alone, numbering only its id when that is taken', () => {
    const outcome = addPageFrom(
      documentOf({ id: 'standard-2', name: 'asdf' }),
      STANDARD_LAYOUT,
      'Standard 2',
    )

    expect(outcome.document.pages[1]?.name).toBe('Standard 2')
    expect(outcome.pageId).toBe('standard-2-2')
  })

  it('is what a page created without a name is called', () => {
    const before = documentOf({ name: 'Standard' }, { name: 'Page 3' })

    expect(addPageFrom(before, STANDARD_LAYOUT).document.pages[2]?.name).toBe(
      newPageName(before.pages, STANDARD_LAYOUT),
    )
    expect(addPage(before).document.pages[2]?.name).toBe(newPageName(before.pages, null))
  })
})

describe('addPageFrom', () => {
  it('appends a page holding the starting layout’s panels, named after it', () => {
    const outcome = addPageFrom(documentOf({ id: 'overview', name: 'Overview' }), STANDARD_LAYOUT)

    expect(names(outcome.document)).toEqual(['Overview', 'Standard'])
    expect(outcome.pageId).toBe('standard')
    expect(outcome.document.pages[1]).toEqual({
      id: 'standard',
      name: 'Standard',
      panels: STANDARD_LAYOUT.panels(),
    })
  })

  it('numbers the name when a page already has it, rather than making two “Standard” tabs', () => {
    const once = addPageFrom(documentOf({ id: 'overview', name: 'Overview' }), STANDARD_LAYOUT)
    const twice = addPageFrom(once.document, STANDARD_LAYOUT)
    const thrice = addPageFrom(twice.document, STANDARD_LAYOUT)

    expect(names(thrice.document)).toEqual(['Overview', 'Standard', 'Standard 2', 'Standard 3'])
    expect(ids(thrice.document)).toEqual(['overview', 'standard', 'standard-2', 'standard-3'])
    expect(thrice.pageId).toBe('standard-3')
  })

  it('never reuses an id, even one a renamed page kept', () => {
    // The first Standard page was renamed, so its name is free but its id is
    // not. The name moves on with the id, so the address still reads as the tab.
    const outcome = addPageFrom(documentOf({ id: 'standard', name: 'Wall Display' }), STANDARD_LAYOUT)

    expect(names(outcome.document)).toEqual(['Wall Display', 'Standard 2'])
    expect(outcome.pageId).toBe('standard-2')
  })

  it('gives each page its own panels, so editing one leaves the other alone', () => {
    const once = addPageFrom(documentOf({ id: 'overview' }), STANDARD_LAYOUT)
    const twice = addPageFrom(once.document, STANDARD_LAYOUT)

    expect(twice.document.pages[2]?.panels).not.toBe(twice.document.pages[1]?.panels)
    expect(twice.document.pages[2]?.panels[0]).not.toBe(twice.document.pages[1]?.panels[0])
  })

  it('leaves the other pages untouched, panels and all', () => {
    const before = documentOf(
      { id: 'overview', name: 'Overview', source: ALL_MODELS },
      { id: 'watch', name: 'Watch' },
    )
    const outcome = addPageFrom(before, STANDARD_LAYOUT)

    expect(outcome.document.pages[0]).toBe(before.pages[0])
    expect(outcome.document.pages[1]).toBe(before.pages[1])
    expect(outcome.document.version).toBe(before.version)
  })

  it('takes a typed name for the tab and derives the id from it', () => {
    const outcome = addPageFrom(documentOf({ id: 'overview' }), STANDARD_LAYOUT, '  Training  ')

    expect(outcome.pageId).toBe('training')
    expect(outcome.document.pages[1]).toEqual({
      id: 'training',
      name: 'Training',
      panels: STANDARD_LAYOUT.panels(),
    })
  })

  it('names a page given a blank name after the layout, as if none was typed', () => {
    const outcome = addPageFrom(documentOf({ id: 'overview' }), STANDARD_LAYOUT, '   ')

    expect(outcome.pageId).toBe('standard')
    expect(outcome.document.pages[1]?.name).toBe('Standard')
  })

  it('keeps a typed name another page already has, and gives it an id of its own', () => {
    const outcome = addPageFrom(
      documentOf({ id: 'training', name: 'Training' }),
      STANDARD_LAYOUT,
      'Training',
    )

    expect(names(outcome.document)).toEqual(['Training', 'Training'])
    expect(outcome.pageId).toBe('training-2')
  })

  it('starts the page automatic, like every new page, rather than pinning a source', () => {
    const outcome = addPageFrom(documentOf({ id: 'overview' }), STANDARD_LAYOUT)

    expect(outcome.document.pages[1]).not.toHaveProperty('source')
  })
})

describe('renamePage', () => {
  it('renames the page named and nothing else', () => {
    const next = renamePage(documentOf({ id: 'a', name: 'Overview' }, { id: 'b', name: 'Logs' }), 'b', 'Debugging')

    expect(names(next)).toEqual(['Overview', 'Debugging'])
  })

  it('keeps the id, which is the whole point of the id being separate from the name', () => {
    const next = renamePage(documentOf({ id: 'overview', name: 'Overview' }), 'overview', 'Wall Display')

    expect(ids(next)).toEqual(['overview'])
  })

  it('trims what the operator typed', () => {
    const next = renamePage(documentOf({ id: 'a', name: 'Overview' }), 'a', '  Wall Display  ')

    expect(names(next)).toEqual(['Wall Display'])
  })

  it('refuses a blank name, because a page with no name has no tab to click', () => {
    const before = documentOf({ id: 'a', name: 'Overview' })

    expect(renamePage(before, 'a', '   ')).toBe(before)
  })

  it('is the same document back when no page has that id', () => {
    const before = documentOf({ id: 'a', name: 'Overview' })

    expect(renamePage(before, 'gone', 'Anything')).toBe(before)
  })
})

describe('setPageSource', () => {
  it('stores the chosen source on the named page and only there', () => {
    const next = setPageSource(
      documentOf({ id: 'overview' }, { id: 'global' }),
      'global',
      ALL_MODELS,
    )

    expect(next.pages[0].source).toBeUndefined()
    expect(next.pages[1].source).toEqual({ kind: 'all' })
  })

  it('replaces one engine with another', () => {
    const configured = documentOf({
      id: 'p',
      source: { kind: 'engine', endpoint: 'http://localhost:8000' },
    })
    const next = setPageSource(configured, 'p', { kind: 'engine', endpoint: 'http://localhost:8001' })

    expect(next.pages[0].source).toEqual({ kind: 'engine', endpoint: 'http://localhost:8001' })
  })

  it('removes the field on the way back to automatic, rather than storing a sentinel', () => {
    // Absent is what "never configured" looks like everywhere else in the
    // document, and it is what lets the page follow a host that changes.
    const configured = documentOf({ id: 'p', source: ALL_MODELS })
    const next = setPageSource(configured, 'p', null)

    expect(next.pages[0]).not.toHaveProperty('source')
  })

  it('returns the same document when nothing would change', () => {
    const document = documentOf({ id: 'p', source: ALL_MODELS }, { id: 'q' })

    expect(setPageSource(document, 'p', { kind: 'all' })).toBe(document)
    expect(setPageSource(document, 'q', null)).toBe(document)
    expect(setPageSource(document, 'missing', ALL_MODELS)).toBe(document)
  })

  it('keeps the untouched pages by identity', () => {
    const document = documentOf({ id: 'p' }, { id: 'q' })
    const next = setPageSource(document, 'p', ALL_MODELS)

    expect(next.pages[1]).toBe(document.pages[1])
  })
})

describe('movePage', () => {
  const three = () => documentOf({ id: 'a' }, { id: 'b' }, { id: 'c' })

  it('swaps the page with the one on its left', () => {
    expect(ids(movePage(three(), 'b', 'left'))).toEqual(['b', 'a', 'c'])
  })

  it('swaps the page with the one on its right', () => {
    expect(ids(movePage(three(), 'b', 'right'))).toEqual(['a', 'c', 'b'])
  })

  it('is the same document back at either end, so there is nothing to write', () => {
    const document = three()

    expect(movePage(document, 'a', 'left')).toBe(document)
    expect(movePage(document, 'c', 'right')).toBe(document)
  })

  it('is the same document back for a page the document does not have', () => {
    const document = three()

    expect(movePage(document, 'gone', 'left')).toBe(document)
  })

  it('keeps every page by identity, the moved one included', () => {
    const document = three()
    const next = movePage(document, 'a', 'right')

    expect(next.pages[0]).toBe(document.pages[1])
    expect(next.pages[1]).toBe(document.pages[0])
    expect(next.pages[2]).toBe(document.pages[2])
    expect(ids(document)).toEqual(['a', 'b', 'c'])
  })
})

describe('removePage', () => {
  /** Narrows the outcome, so a spec reads the removal rather than the union. */
  function removed(document: DashboardDocument, pageId: string) {
    const outcome = removePage(document, pageId)
    if (outcome.status !== 'removed') throw new Error(`expected a removal, got ${outcome.status}`)
    return outcome
  }

  it('removes the page and lands on the one before it', () => {
    const outcome = removed(documentOf({ id: 'a' }, { id: 'b' }, { id: 'c' }), 'c')

    expect(ids(outcome.document)).toEqual(['a', 'b'])
    expect(outcome.nextPageId).toBe('b')
  })

  it('lands on the page after when the first one goes, so there is always somewhere to be', () => {
    expect(removed(documentOf({ id: 'a' }, { id: 'b' }), 'a').nextPageId).toBe('b')
  })

  it('refuses the last page, which would leave the dashboard with nothing to show', () => {
    expect(removePage(documentOf({ id: 'only' }), 'only')).toEqual({ status: 'last-page' })
  })

  it('changes nothing for a page the document does not have', () => {
    const outcome = removed(documentOf({ id: 'a' }, { id: 'b' }), 'gone')

    expect(ids(outcome.document)).toEqual(['a', 'b'])
    expect(outcome.nextPageId).toBe('a')
  })
})
