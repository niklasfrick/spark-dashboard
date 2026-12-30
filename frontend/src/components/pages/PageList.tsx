import type { ReactNode } from 'react'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { PageLink } from './PageTabs'

/** The pages as full-width rows, for the mobile menu, with adding one last where
 *  that can be done. */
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
  addPage?: ReactNode
}) {
  return (
    <nav aria-label="Pages">
      <ul>
        {pages.map((page) => (
          <li key={page.id}>
            <PageLink
              page={page}
              active={page.id === activePageId}
              locked={locked}
              onSelect={onSelect}
              row
            />
          </li>
        ))}
        {addPage && <li>{addPage}</li>}
      </ul>
    </nav>
  )
}
