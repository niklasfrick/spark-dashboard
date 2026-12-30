import { Globe } from 'lucide-react'
import type { ComponentType } from 'react'
import { EditedDashboard } from './components/EditedDashboard'
import { PublicDashboardEditor } from './components/PublicDashboardEditor'
import { IconOrRowLink } from './components/ui/controls'
import { ViewedDashboard } from './components/ViewedDashboard'
import { LogStreamProvider } from './hooks/LogStreamProvider'
import { MetricsStoreProvider } from './hooks/MetricsStoreProvider'
import { useDashboardConfiguration } from './hooks/useDashboardConfiguration'
import { useRoute } from './hooks/useRoute'
import { useSite } from './hooks/useSite'
import { PUBLIC_EDITOR_SITE, type DashboardSite } from './lib/site'

/**
 * The store providers sit above the page, so the ring buffers and the one
 * connection per engine's logs survive navigating between pages rather than
 * being rebuilt each time.
 */
function App() {
  const route = useRoute()
  const Dashboard = DASHBOARDS[useSite().name]
  return (
    <MetricsStoreProvider>
      <LogStreamProvider>
        <Dashboard pageId={route.kind === 'page' ? route.pageId : null} />
      </LogStreamProvider>
    </MetricsStoreProvider>
  )
}

/** The operator's own dashboard, with the way to the public one where there is one. */
function PrivateDashboard({ pageId }: { pageId: string | null }) {
  const configuration = useDashboardConfiguration()
  return (
    <EditedDashboard
      pageId={pageId}
      configuration={configuration}
      tools={
        configuration.publicPort && (
          // A page load, so that nothing kept of one feed is there for the other.
          <IconOrRowLink label="Public dashboard" href={PUBLIC_EDITOR_SITE.basePath}>
            <Globe aria-hidden />
          </IconOrRowLink>
        )
      }
    />
  )
}

const DASHBOARDS: Record<DashboardSite['name'], ComponentType<{ pageId: string | null }>> = {
  private: PrivateDashboard,
  'public-editor': PublicDashboardEditor,
  'public-viewer': ViewedDashboard,
}

export default App
