import type { ComponentType } from 'react'
import { EditedDashboard } from './components/EditedDashboard'
import { PublicDashboardEditor } from './components/PublicDashboardEditor'
import { ViewedDashboard } from './components/ViewedDashboard'
import { LogStreamProvider } from './hooks/LogStreamProvider'
import { MetricsStoreProvider } from './hooks/MetricsStoreProvider'
import { useDashboardConfiguration } from './hooks/useDashboardConfiguration'
import { useRoute } from './hooks/useRoute'
import { useSite } from './hooks/useSite'
import type { DashboardSite } from './lib/site'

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

/** The operator's own dashboard. */
function PrivateDashboard({ pageId }: { pageId: string | null }) {
  return <EditedDashboard pageId={pageId} configuration={useDashboardConfiguration()} />
}

const DASHBOARDS: Record<DashboardSite['name'], ComponentType<{ pageId: string | null }>> = {
  private: PrivateDashboard,
  'public-editor': PublicDashboardEditor,
  'public-viewer': ViewedDashboard,
}

export default App
