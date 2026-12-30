import { EditedDashboard } from './components/EditedDashboard'
import { LogStreamProvider } from './hooks/LogStreamProvider'
import { MetricsStoreProvider } from './hooks/MetricsStoreProvider'
import { useDashboardConfiguration } from './hooks/useDashboardConfiguration'
import { useRoute } from './hooks/useRoute'

/**
 * The store providers sit above the page, so the ring buffers and the one
 * connection per engine's logs survive navigating between pages rather than
 * being rebuilt each time.
 */
function App() {
  const route = useRoute()
  return (
    <MetricsStoreProvider>
      <LogStreamProvider>
        <PrivateDashboard pageId={route.kind === 'page' ? route.pageId : null} />
      </LogStreamProvider>
    </MetricsStoreProvider>
  )
}

/** The operator's own dashboard. */
function PrivateDashboard({ pageId }: { pageId: string | null }) {
  return <EditedDashboard pageId={pageId} configuration={useDashboardConfiguration()} />
}

export default App
