import { useLayoutEffect, useState, type ReactNode } from 'react'
import { useDismissablePopover } from '@/hooks/useDismissablePopover'
import { useElementSize } from '@/hooks/useElementSize'
import { pagePath } from '@/lib/dashboard/routes'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { ADD_PAGE_BUTTON_SIZE, fitTabs, TAB_GAP } from './tabFit'

interface PageTabsProps {
  pages: readonly DashboardPage[]
  /** The page being viewed. Not necessarily one of `pages` — a URL can name a
   *  page that has since been deleted. */
  activePageId: string
  /**
   * A layout is being edited, so leaving the page would throw the session away.
   * The tabs stay visible and say where the operator is; they just do not go
   * anywhere until the edit is saved or discarded.
   */
  locked: boolean
  onSelect: (page: DashboardPage) => void
  /**
   * The "+" that adds a page. It follows the last tab, or the overflow button,
   * in a box `ADD_PAGE_BUTTON_SIZE` wide that the fit pays for up front.
   */
  addPage?: ReactNode
}

/**
 * The pages of this dashboard, as tabs in the masthead.
 *
 * Tabs rather than a sidebar: a sidebar costs horizontal space permanently, in a
 * layout whose entire premise is fitting the viewport, and on a wall display a
 * visible row of page names beats a dropdown nobody is standing close enough to
 * open. Tabs that do not fit move into a menu, so a dashboard with a dozen pages
 * degrades to a shorter strip rather than an unusable header.
 *
 * Every tab is a real link to the page's own URL, so middle-click, open-in-new-
 * tab and bookmarking all work; the click handler takes over only to avoid
 * reloading the application and dropping every metrics socket with it.
 */
export function PageTabs({ pages, activePageId, locked, onSelect, addPage }: PageTabsProps) {
  const [stripRef, strip] = useElementSize<HTMLDivElement>()
  // The natural width of every tab, measured off a hidden copy of the whole
  // strip. Measuring the *visible* tabs instead would be circular — hiding a tab
  // is what removes its width, so the widths would depend on the answer they are
  // the input to, and the strip would oscillate.
  const [measureRef, measured] = useElementSize<HTMLDivElement>()
  const [widths, setWidths] = useState<readonly number[]>([])

  useLayoutEffect(() => {
    const row = measureRef.current
    if (!row) return

    const next = Array.from(row.children).map((child) => (child as HTMLElement).offsetWidth)
    setWidths((current) => (sameWidths(current, next) ? current : next))
    // The measured row's own width stands in for everything that can change a
    // tab's width without changing the page list — a font finishing loading,
    // most of all.
  }, [pages, measured.width, measureRef])

  const activeIndex = pages.findIndex((page) => page.id === activePageId)
  // What the "+" costs, gap included. Nothing else on the strip may take it.
  const reserved = addPage ? ADD_PAGE_BUTTON_SIZE + TAB_GAP : 0
  const { visible, overflow } = fitTabs(
    // Before the first measurement every width is missing, which reads as
    // unmeasured and shows every tab — the same thing jsdom sees.
    pages.map((_, index) => widths[index] ?? 0),
    activeIndex,
    strip.width,
    reserved,
  )

  if (pages.length === 0) return null

  return (
    // Everything that decides a width is inline rather than Tailwind, for the
    // reason `GridPage` measures itself inline: the widths here are the input to
    // which tabs are shown, so they have to hold in the browser test project,
    // which runs no Tailwind build. The gap is the constant the fit is computed
    // from, so the strip and the arithmetic cannot drift apart. Colour, type and
    // radius stay in classes — nothing there changes a measurement.
    <nav aria-label="Pages" style={{ flex: 1, minWidth: 0 }}>
      <div ref={stripRef} style={ROW}>
        {/* Only the tabs are clipped. The menu button and the "+" sit outside
            this box, because the menu hangs below the row — inside, the very
            thing that keeps a tab from overhanging the header would swallow
            the dropdown whole, on exactly the narrow screens that need it
            most. */}
        <div style={TABS}>
          {/* Bare spans, not list items: a span measures its own content
              wherever it lands, while a block-level wrapper would measure the
              container it sits in and report every tab as full width. */}
          <div ref={measureRef} aria-hidden style={MEASURING_ROW}>
            {pages.map((page) => (
              <span key={page.id} className={tabClass(false)}>
                {page.name}
              </span>
            ))}
          </div>

          {visible.length > 0 && (
            <ul style={{ display: 'flex', alignItems: 'center', gap: TAB_GAP }}>
              {visible.map((index) => (
                <li key={pages[index].id}>
                  <PageLink
                    page={pages[index]}
                    active={index === activeIndex}
                    locked={locked}
                    onSelect={onSelect}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>

        {overflow.length > 0 && (
          <OverflowMenu
            pages={overflow.map((index) => pages[index])}
            activePageId={activePageId}
            // With no tab on the strip, this button is the only thing left that
            // can say which page is showing — so it says it, instead of counting
            // pages nobody can see.
            label={
              activeIndex >= 0 && overflow.includes(activeIndex)
                ? pages[activeIndex].name
                : `${overflow.length} more`
            }
            reserved={reserved}
            locked={locked}
            onSelect={onSelect}
          />
        )}

        {addPage && <div style={ADD_PAGE_SLOT}>{addPage}</div>}
      </div>
    </nav>
  )
}

/** The whole strip: the clipped tab area, then the menu button and the "+" beside it. */
const ROW: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: TAB_GAP,
  minWidth: 0,
}

/**
 * The tabs, and the only thing that clips: a tab is never half on screen, so
 * what does not fit is in the menu rather than sliced at the edge.
 *
 * It shrinks but does not grow, so the menu button and the "+" sit beside the
 * last tab instead of being pushed to the far end of the header. The vertical
 * padding keeps the clip off the tabs themselves — an active tab's border is
 * inside the box rather than on its boundary.
 */
const TABS: React.CSSProperties = {
  position: 'relative',
  flex: '0 1 auto',
  minWidth: 0,
  paddingBlock: 2,
  overflow: 'hidden',
}

/** Exactly the width `fitTabs` reserved, whatever the slot holds. */
const ADD_PAGE_SLOT: React.CSSProperties = {
  display: 'flex',
  flexShrink: 0,
  width: ADD_PAGE_BUTTON_SIZE,
}

/**
 * The hidden copy every width is read off. Out of flow and at its natural width,
 * so it neither pushes the real strip around nor gets squeezed by it — a
 * measuring row that the container had already narrowed would measure the answer
 * rather than the question.
 */
const MEASURING_ROW: React.CSSProperties = {
  position: 'absolute',
  left: 0,
  top: 0,
  display: 'flex',
  gap: TAB_GAP,
  width: 'max-content',
  visibility: 'hidden',
  pointerEvents: 'none',
}

/** The pages that did not fit, behind one button, still one click away. */
function OverflowMenu({
  pages,
  activePageId,
  label,
  reserved,
  locked,
  onSelect,
}: {
  pages: readonly DashboardPage[]
  activePageId: string
  /** What the button reads: a count, or the current page when no tab fits. */
  label: string
  /** Width kept free beside it for the "+". */
  reserved: number
  locked: boolean
  onSelect: (page: DashboardPage) => void
}) {
  const { open, setOpen, toggle, containerRef } = useDismissablePopover<HTMLDivElement>()

  return (
    // `maxWidth` rather than a shrinking button: a page name can be long, and
    // one that overran the strip would be clipped by it exactly as a tab would,
    // or push the "+" off the end of the header.
    <div
      ref={containerRef}
      // Less the gap before it too: the clipped tab box sits there even empty.
      style={{
        position: 'relative',
        flexShrink: 0,
        maxWidth: `calc(100% - ${reserved + TAB_GAP}px)`,
      }}
    >
      <button
        type="button"
        onClick={toggle}
        aria-haspopup="true"
        aria-expanded={open}
        style={{ maxWidth: '100%', boxSizing: 'border-box' }}
        className="truncate text-[11px] px-2 py-1 rounded-md border border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors whitespace-nowrap"
      >
        {label}
      </button>

      {open && (
        <ul
          aria-label="More pages"
          className="absolute left-0 top-full z-20 mt-1 w-52 max-h-[60vh] overflow-y-auto rounded-md border border-white/[0.08] bg-[#0d0d10] p-1 shadow-xl"
        >
          {pages.map((page) => (
            <li key={page.id}>
              <PageLink
                page={page}
                active={page.id === activePageId}
                locked={locked}
                onSelect={(selected) => {
                  setOpen(false)
                  onSelect(selected)
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function PageLink({
  page,
  active,
  locked,
  onSelect,
  row = false,
}: {
  page: DashboardPage
  active: boolean
  locked: boolean
  onSelect: (page: DashboardPage) => void
  /** A row of the mobile menu, sized for a thumb, rather than a tab. */
  row?: boolean
}) {
  return (
    <a
      href={pagePath(page)}
      // The current page is announced as such rather than only coloured, so the
      // strip says where the operator is without relying on the accent green.
      aria-current={active ? 'page' : undefined}
      aria-disabled={locked || undefined}
      title={locked ? 'Save or discard your layout changes to switch pages.' : undefined}
      onClick={(event) => {
        // Never a full page load: the metrics socket, the history buffers and
        // the log connections all live above the router and must survive a page
        // switch. Modified clicks are left to the browser, which is the whole
        // reason these are links.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        if (!locked) onSelect(page)
      }}
      className={`${tabClass(active, row)} ${locked ? 'cursor-not-allowed opacity-50' : ''}`}
    >
      {page.name}
    </a>
  )
}

/**
 * One class list, so the hidden measuring row measures the tabs that ship.
 *
 * `block` is load-bearing, not styling. An inline anchor's vertical padding and
 * border hang outside its line box, so the strip — which clips what does not fit
 * — would cut the bottom off the tab the operator is on.
 *
 * The focus ring sits on the tab's border, not outside it, for the same reason:
 * the strip would clip the side of a ring on the first or last tab.
 */
function tabClass(active: boolean, row = false): string {
  const size = row ? 'truncate px-3 py-[11px] text-sm' : 'px-2.5 py-1 text-[11px]'
  return `block whitespace-nowrap rounded-md ${size} transition-colors focus-visible:-outline-offset-1 ${
    active
      ? 'bg-[#76B900]/15 text-[#cfe98a] border border-[#76B900]/30'
      : 'border border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06]'
  }`
}

function sameWidths(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((width, index) => width === b[index])
}
