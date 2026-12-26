import { useCallback, useState } from 'react'
import { useDashboardConfiguration } from './hooks/useDashboardConfiguration'
import { useMetrics } from './hooks/useMetrics'
import { useMetricsStore } from './hooks/useMetricsStore'
import { useLastViewedPage } from './hooks/useLastViewedPage'
import { usePageActions } from './hooks/usePageActions'
import { useRoute } from './hooks/useRoute'
import { useTheme } from './hooks/useTheme'
import { LogStreamProvider } from './hooks/LogStreamProvider'
import { MetricsStoreProvider } from './hooks/MetricsStoreProvider'
import { AppHeader } from './components/AppHeader'
import { ConfigurationNotices } from './components/ConfigurationNotices'
import { GridPageEditor } from './components/grid/GridPageEditor'
import { PageConfig } from './components/grid/PageConfig'
import { PageBar } from './components/pages/PageBar'
import { withPagePanels } from './lib/dashboard/editing'
import { canRemovePage } from './lib/dashboard/pages'
import type { SaveOutcome } from './lib/dashboard/client'
import type { DashboardDocument, DashboardPage, DashboardPanel } from './lib/dashboard/schema'

/**
 * One dashboard page: the masthead, the configuration banners, and the panels.
 *
 * Snapshots are ingested here and nowhere else — each panel subscribes to its
 * own series through the store, so this shell does not re-render per snapshot
 * however many panels the page holds.
 */
function DashboardPageView({ pageId }: { pageId: string | null }) {
  const { connectionStatus, isStale } = useMetrics(useMetricsStore())
  const { document, notices: configurationNotices, readOnly, save, reset } =
    useDashboardConfiguration()
  // The edit session lives in the editor below, but the header has to know about
  // it: switching pages unmounts the session, so the page list holds still for
  // as long as there is unsaved work in it.
  const [editing, setEditing] = useState(false)

  // Null document means the load has not resolved; rendering nothing beats
  // flashing the preset past an operator whose real page is milliseconds away.
  //
  // A null pageId is the root URL, which pins no page — see
  // `lib/dashboard/routes`. It returns to the page this browser last opened
  // while the document still has it, and otherwise follows the page list. There
  // is always a first page to follow: a stored document with no pages is not
  // something an operator can be shown, so the loader resolves that to the
  // preset before it reaches here.
  const pinned = document && pageId !== null ? findPage(document, pageId) : undefined
  const lastViewed = useLastViewedPage(pinned?.id ?? null)
  const page =
    document &&
    (pageId === null
      ? ((lastViewed !== null && findPage(document, lastViewed)) || document.pages[0])
      : pinned)

  // The whole document is written, not the page: it is one instance-scoped
  // configuration, and a save has to carry the pages the operator was not
  // editing along with the one they were.
  const savePanels = useCallback(
    (panels: DashboardPanel[]) =>
      document && page
        ? save(withPagePanels(document, page.id, panels))
        : Promise.resolve<SaveOutcome['status']>('failed'),
    [document, page, save],
  )

  // Every page write, for the page in view, behind one lock: the header adds
  // pages, and the page's own Page config renames, moves, repoints and deletes it.
  const actions = usePageActions(document, page?.id, save, reset)

  return (
    <div className="h-dvh flex flex-col overflow-hidden">
      <AppHeader
        status={connectionStatus}
        isStale={isStale}
        pages={(closeMenu) =>
          document && (
            <PageBar
              document={document}
              // The bar highlights the page being viewed; at the root that is
              // whichever one resolved, so the first tab reads as selected
              // rather than none of them.
              activePageId={page?.id ?? pageId ?? ''}
              readOnly={readOnly}
              editing={editing}
              actions={actions}
              closeMenu={closeMenu}
            />
          )
        }
      />

      <ConfigurationNotices notices={configurationNotices} />

      <main className="flex-1 min-h-0 p-3 lg:p-4 2xl:p-5 min-[1920px]:p-6">
        {page && (
          <GridPageEditor
            key={page.id}
            page={page}
            readOnly={readOnly}
            onSave={savePanels}
            pageConfig={
              <PageConfig
                page={page}
                position={document.pages.indexOf(page)}
                pageCount={document.pages.length}
                canDelete={canRemovePage(document)}
                readOnly={readOnly}
                actions={actions}
              />
            }
            onEditingChange={setEditing}
          />
        )}
        {document && !page && pageId !== null && <MissingPage pageId={pageId} />}
      </main>
    </div>
  )
}

/**
 * What a kiosk URL lands on once the page it names has been deleted. The way
 * out is the root, which falls back to the first page and so always has
 * something to show.
 */
function MissingPage({ pageId }: { pageId: string }) {
  return (
    <div className="h-full flex items-center justify-center">
      <div className="text-center">
        <h2 className="text-xl font-bold text-zinc-50 mb-2">No page at this address</h2>
        <p className="text-zinc-400 mb-4">
          The dashboard configuration has no page “{pageId}”. It may have been deleted.
        </p>
        <a href="/" className="underline">
          Back to the dashboard
        </a>
      </div>
    </div>
  )
}

function findPage(document: DashboardDocument, pageId: string): DashboardPage | undefined {
  return document.pages.find((candidate) => candidate.id === pageId)
}

/**
 * The store providers sit above the page, so the ring buffers and the one
 * connection per engine's logs survive navigating between pages rather than
 * being rebuilt each time.
 */
function App() {
  const route = useRoute()
  // Here as well as in the switch, which is not on screen in every mode.
  useTheme()

  return (
    <MetricsStoreProvider>
      <LogStreamProvider>
        <DashboardPageView pageId={route.kind === 'page' ? route.pageId : null} />
      </LogStreamProvider>
    </MetricsStoreProvider>
  )
}

export default App
