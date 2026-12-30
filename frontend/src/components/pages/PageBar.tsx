import { navigateTo } from '@/hooks/useRoute'
import type { PageActions } from '@/hooks/usePageActions'
import { useSite } from '@/hooks/useSite'
import { pagePath } from '@/lib/dashboard/routes'
import type { DashboardDocument } from '@/lib/dashboard/schema'
import { NewPageControl } from './NewPageControl'
import { PageList } from './PageList'
import { PageTabs } from './PageTabs'

interface PageBarProps {
  document: DashboardDocument
  /** The page the URL names. Not necessarily one the document still has. */
  activePageId: string
  /** Nothing can be written on this instance; the standing banner says why. */
  readOnly: boolean
  actions: Pick<PageActions, 'busy' | 'create'>
  /** Set when the bar is in the mobile menu, which then closes on going to a page. */
  closeMenu?: () => void
}

/**
 * The page list in the header, with the "+" that adds a page after the last
 * tab. Renaming and deleting the page in view live in its Page config, beside
 * Edit layout.
 *
 * In the mobile menu the same pages and the same "+" are a list of rows.
 */
export function PageBar({ document, activePageId, readOnly, actions, closeMenu }: PageBarProps) {
  const { basePath } = useSite()
  const Pages = closeMenu ? PageList : PageTabs

  return (
    <Pages
      pages={document.pages}
      activePageId={activePageId}
      locked={actions.busy}
      onSelect={(selected) => {
        navigateTo(pagePath(selected, basePath))
        closeMenu?.()
      }}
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
