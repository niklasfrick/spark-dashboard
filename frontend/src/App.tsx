import { useCallback, useState } from 'react'
import { ConnectionLostContext } from './hooks/useConnectionLost'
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
import { ConnectionBadge } from './components/ConnectionBadge'
import { ConfigurationNotices } from './components/ConfigurationNotices'
import { GridPageEditor } from './components/grid/GridPageEditor'
import { PageConfig } from './components/grid/PageConfig'
import { ThemeSwitch } from './components/ThemeSwitch'
import { PageBar } from './components/pages/PageBar'
import { withPagePanels } from './lib/dashboard/editing'
import { canRemovePage } from './lib/dashboard/pages'
import type { SaveOutcome } from './lib/dashboard/client'
import type { DashboardDocument, DashboardPage, DashboardPanel } from './lib/dashboard/schema'

/**
 * One dashboard page: the header, the configuration notices, and the panels.
 *
 * Snapshots are ingested here and nowhere else — each panel subscribes to its
 * own series through the store, so this shell does not re-render per snapshot
 * however many panels the page holds.
 */
function DashboardPageView({ pageId }: { pageId: string | null }) {
  const { connectionStatus, isStale } = useMetrics(useMetricsStore())
  const { document, notices: configurationNotices, readOnly, save, reset } =
    useDashboardConfiguration()
  // The edit session lives in the page below, and while it is open the header is
  // its edit bar. The page draws its controls into the header itself, so they
  // stay part of the session.
  const [editing, setEditing] = useState(false)
  const [controls, setControls] = useState<HTMLDivElement | null>(null)
  const [alarmSlot, setAlarmSlot] = useState<HTMLDivElement | null>(null)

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

  const lost = connectionStatus !== 'connected' || isStale
  const connection = <ConnectionBadge status={connectionStatus} isStale={isStale} />

  return (
    // On a phone this is what scrolls, under a header that stays.
    <div className="flex h-dvh flex-col overflow-hidden phone:scroll-pt-28 phone:overflow-x-hidden phone:overflow-y-auto">
      <AppHeader
        pageName={page?.name}
        status={page && !lost ? <div ref={setAlarmSlot} className="contents" /> : connection}
        editing={editing}
        controlsRef={setControls}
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
      />

      <ConfigurationNotices notices={configurationNotices} />

      {/* Three pixels short of the page margin: the grid keeps that much round
          every panel. */}
      <main className="min-h-0 flex-1 px-[5px] pb-[5px] phone:flex-[1_0_auto]">
        <ConnectionLostContext.Provider value={lost}>
          {page && (
            <GridPageEditor
              key={page.id}
              page={page}
              readOnly={readOnly}
              controls={controls}
              alarmSlot={alarmSlot}
              connection={connection}
              onSave={savePanels}
              tools={
                <>
                  <ThemeSwitch />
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
        </ConnectionLostContext.Provider>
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
    <div className="grid h-full place-content-center gap-2 p-4 text-center">
      <h2 className="text-lg font-bold">No page at this address</h2>
      <p className="text-ink-2">
        The dashboard configuration has no page “{pageId}”. It may have been deleted.
      </p>
      <p>
        <a href="/" className="underline underline-offset-2">
          Back to the dashboard
        </a>
      </p>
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
