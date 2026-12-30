import { useShownDocument } from '@/hooks/useShownDocument'
import { useViewedPage } from '@/hooks/useViewedPage'
import { DashboardFrame } from './DashboardFrame'
import { GridPageViewer } from './grid/GridPageViewer'
import { PageMessage } from './PageMessage'
import { PageNavigation } from './pages/PageBar'
import { ThemeSwitch } from './ThemeSwitch'

/** The public dashboard as a visitor has it: nothing in it can save. */
export function ViewedDashboard({ pageId }: { pageId: string | null }) {
  const shown = useShownDocument()
  const document = shown.status === 'shown' ? shown.document : null
  const page = useViewedPage(document, pageId)

  return (
    <DashboardFrame
      document={document}
      pageId={pageId}
      page={page}
      pages={(closeMenu) =>
        document && (
          <PageNavigation
            document={document}
            activePageId={page?.id ?? pageId ?? ''}
            closeMenu={closeMenu}
          />
        )
      }
    >
      {(header) =>
        page ? (
          <GridPageViewer key={page.id} {...header} page={page} tools={<ThemeSwitch />} />
        ) : (
          shown.status === 'unavailable' && (
            <PageMessage title="This dashboard cannot be shown">
              <p role="alert" className="text-ink-2">
                It could not be loaded. Reload the page to try again.
              </p>
            </PageMessage>
          )
        )
      }
    </DashboardFrame>
  )
}
