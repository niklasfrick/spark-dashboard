import { navigateTo } from '@/hooks/useRoute'
import type { PageActions } from '@/hooks/usePageActions'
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
  /** A layout edit session is open on the page being viewed. */
  editing: boolean
  actions: Pick<PageActions, 'busy' | 'create'>
  /** Set when the bar is in the mobile menu, which then closes on going to a page. */
  closeMenu?: () => void
}

/**
 * The page list in the header, with the "+" that adds a page after the last
 * tab. Renaming and deleting the page in view live in its Page config, beside
 * Edit layout.
 *
 * The whole bar goes quiet while a layout is being edited. The edit session
 * lives in the page below and dies with it, so leaving mid-edit would silently
 * discard work the operator has been told is unsaved, and the way out is the
 * Save and Discard buttons that are already on screen.
 *
 * In the mobile menu the same pages and the same "+" are a list of rows.
 */
export function PageBar({ document, activePageId, readOnly, editing, actions, closeMenu }: PageBarProps) {
  const Pages = closeMenu ? PageList : PageTabs

  return (
    <Pages
      pages={document.pages}
      activePageId={activePageId}
      locked={editing || actions.busy}
      onSelect={(selected) => {
        navigateTo(pagePath(selected))
        closeMenu?.()
      }}
      addPage={
        <NewPageControl
          pages={document.pages}
          readOnly={readOnly}
          locked={editing}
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
