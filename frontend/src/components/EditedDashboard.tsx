import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { DashboardConfigurationState } from '@/hooks/useDashboardConfiguration'
import { usePageActions } from '@/hooks/usePageActions'
import { useViewedPage } from '@/hooks/useViewedPage'
import type { SaveOutcome } from '@/lib/dashboard/client'
import type { DashboardColors } from '@/lib/dashboard/colors'
import { withPagePanels } from '@/lib/dashboard/editing'
import { canRemovePage } from '@/lib/dashboard/pages'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { ColorsButton, ColorsDialog } from './ColorsControl'
import { ConfigurationNotices } from './ConfigurationNotices'
import { DashboardFrame } from './DashboardFrame'
import { GridPageEditor } from './grid/GridPageEditor'
import { PageConfig } from './grid/PageConfig'
import { PageBar } from './pages/PageBar'
import { ThemeSwitch } from './ThemeSwitch'

/** A dashboard the operator can change: its panels, its pages and its colors. */
export function EditedDashboard({
  pageId,
  configuration,
  banner,
  tools,
}: {
  pageId: string | null
  configuration: DashboardConfigurationState
  /** Which dashboard this is: see `AppHeader`. */
  banner?: ReactNode
  /** Where else there is to go, before the page's own controls. */
  tools?: ReactNode
}) {
  // A null document means the load has not resolved. Rendering nothing beats
  // flashing the preset past an operator whose real page is milliseconds away.
  const { document, notices, readOnly, save, reset } = configuration
  const page = useViewedPage(document, pageId)
  // The edit session lives in the page below, and while it is open the header is
  // its edit bar.
  const [editing, setEditing] = useState(false)
  // The colors are the whole dashboard's, so their dialog is out here: it stays
  // from one page to the next, and out of an edit session.
  const [coloring, setColoring] = useState(false)
  const colorsButton = useRef<HTMLButtonElement>(null)
  const colorsDialog = useRef<{ leave: () => void }>(null)
  const closeColors = useCallback(() => {
    setColoring(false)
    colorsButton.current?.focus()
  }, [])

  // The whole document is written, not the page: it is one instance-scoped
  // configuration, and a save has to carry the pages the operator was not
  // editing along with the one they were.
  const savePanels = useCallback(
    (
      panels: DashboardPanel[],
      colors: DashboardColors | undefined,
      phoneOrder: string[] | undefined,
    ) =>
      document && page
        ? save({ ...withPagePanels(document, page.id, panels, phoneOrder), colors })
        : Promise.resolve<SaveOutcome['status']>('failed'),
    [document, page, save],
  )

  // Every page write, for the page in view, behind one lock: the header adds
  // pages, and the page's own Page config renames, moves, repoints and deletes it.
  const actions = usePageActions(document, page?.id, save, reset)

  return (
    <DashboardFrame
      document={document}
      pageId={pageId}
      page={page}
      editing={editing}
      covered={coloring && !editing}
      banner={banner}
      notices={<ConfigurationNotices notices={notices} />}
      pages={(closeMenu) =>
        document && (
          <PageBar
            document={document}
            // The bar highlights the page being viewed; at the root that is
            // whichever one resolved, so the first tab reads as selected
            // rather than none of them.
            activePageId={page?.id ?? pageId ?? ''}
            readOnly={readOnly}
            actions={actions}
            closeMenu={closeMenu}
          />
        )
      }
    >
      {(header) => (
        <>
          {document && page && (
            <GridPageEditor
              key={page.id}
              {...header}
              page={page}
              readOnly={readOnly}
              onSave={savePanels}
              tools={
                <>
                  {tools}
                  <ThemeSwitch />
                  <ColorsButton
                    ref={colorsButton}
                    open={coloring}
                    onClick={() => (coloring ? colorsDialog.current?.leave() : setColoring(true))}
                  />
                  <PageConfig
                    page={page}
                    position={document.pages.indexOf(page)}
                    pageCount={document.pages.length}
                    canDelete={canRemovePage(document)}
                    readOnly={readOnly}
                    actions={actions}
                  />
                </>
              }
              onEditingChange={setEditing}
            />
          )}
          {coloring && (
            <ColorsDialog
              ref={colorsDialog}
              trigger={colorsButton}
              paused={editing}
              readOnly={readOnly}
              onSave={actions.setColors}
              onClose={closeColors}
            />
          )}
        </>
      )}
    </DashboardFrame>
  )
}
