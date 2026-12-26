import type { CSSProperties, ReactNode } from 'react'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { PageLink } from './PageTabs'

/** The pages as full-width rows, for the mobile menu, with adding one last. */
export function PageList({
  pages,
  activePageId,
  locked,
  onSelect,
  addPage,
}: {
  pages: readonly DashboardPage[]
  activePageId: string
  locked: boolean
  onSelect: (page: DashboardPage) => void
  addPage: ReactNode
}) {
  return (
    <nav aria-label="Pages">
      <ul className="flex flex-col gap-1">
        {pages.map((page, index) => (
          <li key={page.id} className="mobile-menu-item" style={turn(index + 1)}>
            <PageLink
              page={page}
              active={page.id === activePageId}
              locked={locked}
              onSelect={onSelect}
              row
            />
          </li>
        ))}
        <li className="mobile-menu-item" style={turn(pages.length + 1)}>
          {addPage}
        </li>
      </ul>
    </nav>
  )
}

/** When a row takes its turn in the menu's opening stagger. The badge above is 0. */
function turn(index: number): CSSProperties {
  return { '--turn': index } as CSSProperties
}
