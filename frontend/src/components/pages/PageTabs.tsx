import { ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button, Chosen, MENU_ROW } from '@/components/ui/controls'
import { Popover } from '@/components/ui/Popover'
import { useElementSize } from '@/hooks/useElementSize'
import { NATURAL_ROW, useNaturalWidths } from '@/hooks/useNaturalWidths'
import { useSite } from '@/hooks/useSite'
import { pagePath } from '@/lib/dashboard/routes'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { ADD_PAGE_BUTTON_SIZE, fitRow, ROW_GAP } from '@/lib/fitRow'
import { cn } from '@/lib/utils'

interface PageTabsProps {
  pages: readonly DashboardPage[]
  /** The page being viewed. Not necessarily one of `pages` — a URL can name a
   *  page that has since been deleted. */
  activePageId: string
  /** A page write is in flight, so the tabs hold still until it has landed. */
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
  const activeIndex = pages.findIndex((page) => page.id === activePageId)
  const [measureRef, widths, natural] = useNaturalWidths(pages)
  // What the "+" costs, gap included. Nothing else on the strip may take it.
  const reserved = addPage ? ADD_PAGE_BUTTON_SIZE + ROW_GAP : 0
  const { visible, overflow } = fitRow(
    // Before the first measurement every width is missing, which reads as
    // unmeasured and shows every tab — the same thing jsdom sees.
    pages.map((_, index) => widths[index] ?? 0),
    activeIndex,
    strip.width,
    reserved,
  )

  if (pages.length === 0) return null

  return (
    // Everything that decides a width is inline: the widths here are the input
    // to which tabs are shown. The gap is the constant the fit is computed from,
    // so the strip and the arithmetic cannot drift apart. The strip asks for
    // the room every tab needs and gives way from there, so what it is given
    // does not depend on what it shows. It gives way before a lost connection
    // does, whose words cannot fold, and after the alarms, which can. The pixel
    // over is what it gives up beside them, or the last tab would fold for it.
    <nav
      aria-label="Pages"
      style={{ flex: natural > 0 ? `0 1000 ${natural + reserved + 1}px` : '0 1 auto', minWidth: 0 }}
    >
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
          <div ref={measureRef} aria-hidden style={NATURAL_ROW}>
            {pages.map((page, index) => (
              <span key={page.id} className={tabClass(index === activeIndex)}>
                {page.name}
              </span>
            ))}
          </div>

          {visible.length > 0 && (
            <ul style={{ display: 'flex', alignItems: 'center', gap: ROW_GAP }}>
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
            // can say which page is showing, so it says it instead of counting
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
  gap: ROW_GAP,
  minWidth: 0,
}

/**
 * The tabs, and the only thing that clips: a tab is never half on screen, so
 * what does not fit is in the menu rather than sliced at the edge.
 *
 * It shrinks but does not grow, so the menu button and the "+" sit beside the
 * last tab instead of being pushed to the far end of the header. The clip is
 * four pixels outside the tabs, which is the room a focus ring takes.
 */
const TABS: React.CSSProperties = {
  position: 'relative',
  flex: '0 1 auto',
  minWidth: 0,
  padding: 4,
  margin: -4,
  overflow: 'hidden',
}

/** Exactly the width `fitRow` reserved, whatever the slot holds. */
const ADD_PAGE_SLOT: React.CSSProperties = {
  display: 'flex',
  flexShrink: 0,
  width: ADD_PAGE_BUTTON_SIZE,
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
  return (
    <Popover
      label="More pages"
      width={240}
      menu
      trigger={(props) => (
        <Button
          {...props}
          kind="quiet"
          // A page name can be long, and one that overran the strip would push
          // the "+" off the end of the header. Less the gap before it too: the
          // clipped tab box sits there even empty.
          style={{ flexShrink: 0, maxWidth: `calc(100% - ${reserved + ROW_GAP}px)` }}
        >
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden />
        </Button>
      )}
    >
      {(close) => (
        <ul aria-label="More pages">
          {pages.map((page) => (
            <li key={page.id}>
              <PageLink
                page={page}
                active={page.id === activePageId}
                locked={locked}
                onSelect={(selected) => {
                  close()
                  onSelect(selected)
                }}
                row
              />
            </li>
          ))}
        </ul>
      )}
    </Popover>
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
  /** A row of a menu rather than a tab. */
  row?: boolean
}) {
  const { basePath } = useSite()
  return (
    <a
      href={pagePath(page, basePath)}
      // The current page is announced as such rather than only drawn, so the
      // strip says where the operator is without relying on sight.
      aria-current={active ? 'page' : undefined}
      aria-disabled={locked || undefined}
      onClick={(event) => {
        // Never a full page load: the metrics socket, the history buffers and
        // the log connections all live above the router and must survive a page
        // switch. Modified clicks are left to the browser, which is the whole
        // reason these are links.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        if (!locked) onSelect(page)
      }}
      className={row ? cn(MENU_ROW, active && 'font-bold') : tabClass(active)}
    >
      <span className={row ? 'truncate' : undefined}>{page.name}</span>
      {row && active && <Chosen />}
    </a>
  )
}

/**
 * One class list, so the hidden measuring row measures the tabs that ship.
 *
 * `block` is load-bearing, not styling. An inline anchor's box hangs outside its
 * line box, so the strip, which clips what does not fit, would cut the bottom
 * off the tab the operator is on.
 */
function tabClass(active: boolean): string {
  return cn(
    'block h-8 rounded-sm px-3 leading-8 whitespace-nowrap transition-colors aria-disabled:cursor-not-allowed',
    active
      ? 'chosen font-bold'
      : 'text-ink-2 hovered:bg-hover hovered:text-ink pressed:bg-band',
  )
}
