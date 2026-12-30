import type { ReactNode } from 'react'
import { navigateTo } from '@/hooks/useRoute'
import type { PageActions } from '@/hooks/usePageActions'
import { useSite } from '@/hooks/useSite'
import { pagePath } from '@/lib/dashboard/routes'
import type { DashboardDocument } from '@/lib/dashboard/schema'
import { NewPageControl } from './NewPageControl'
import { PageList } from './PageList'
import { PageTabs } from './PageTabs'

interface PageNavigationProps {
  document: DashboardDocument
  /** The page the URL names. Not necessarily one the document still has. */
  activePageId: string
  /** A page write is in flight, so the pages hold still until it has landed. */
  locked?: boolean
  /** What adds a page, after the last one. */
  addPage?: ReactNode
  /** Set when the pages are in the mobile menu, which then closes on going to one. */
  closeMenu?: () => void
}

/** The page list in the header: tabs, and in the mobile menu a list of rows. */
export function PageNavigation({
  document,
  activePageId,
  locked = false,
  addPage,
  closeMenu,
}: PageNavigationProps) {
  const { basePath } = useSite()
  const Pages = closeMenu ? PageList : PageTabs

  return (
    <Pages
      pages={document.pages}
      activePageId={activePageId}
      locked={locked}
      onSelect={(selected) => {
        navigateTo(pagePath(selected, basePath))
        closeMenu?.()
      }}
      addPage={addPage}
    />
  )
}

interface PageBarProps extends Omit<PageNavigationProps, 'locked' | 'addPage'> {
  /** Nothing can be written on this instance; the standing banner says why. */
  readOnly: boolean
  actions: Pick<PageActions, 'busy' | 'create'>
}

/**
 * The page list with the "+" that adds a page after the last one. Renaming and
 * deleting the page in view live in its Page config, beside Edit layout.
 */
export function PageBar({ readOnly, actions, ...navigation }: PageBarProps) {
  const { document, closeMenu } = navigation
  return (
    <PageNavigation
      {...navigation}
      locked={actions.busy}
      addPage={
        <NewPageControl
          pages={document.pages}
          readOnly={readOnly}
          busy={actions.busy}
          row={closeMenu !== undefined}
          onCreate={async (layout, name) => {
            const created = await actions.create(layout, name)
            if (created) closeMenu?.()
            return created
          }}
        />
      }
    />
  )
}
