import { describe, expect, it } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import type { MetricsHistoryStore } from '@/lib/metricsHistoryStore'
import { formatClock } from '@/lib/format'
import { snapshotAt } from '@/test/snapshot'
import { ConnectionBadge } from './ConnectionBadge'

const AT = new Date(2026, 0, 5, 12, 11, 52).getTime()

function renderBadge(props: Parameters<typeof ConnectionBadge>[0], received = true) {
  let store: MetricsHistoryStore
  function Store() {
    store = useMetricsStore()
    return null
  }
  render(
    <MetricsStoreProvider>
      <Store />
      <ConnectionBadge {...props} />
    </MetricsStoreProvider>,
  )
  if (received) act(() => store.ingest({ ...snapshotAt(1), timestamp_ms: AT }))
}

describe('what the header says about the connection', () => {
  it('says nothing while values arrive', () => {
    renderBadge({ status: 'connected', isStale: false })
    expect(screen.queryByText(/./)).not.toBeInTheDocument()
  })

  it('says which moment the values are from once the connection is lost', () => {
    renderBadge({ status: 'reconnecting', isStale: false })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Connection lost. Values are from 12:11:52. Reconnecting.',
    )
  })

  it('says the same of a connection that has gone silent', () => {
    renderBadge({ status: 'connected', isStale: true })
    expect(screen.getByRole('alert')).toHaveTextContent('No new values since 12:11:52.')
  })

  it('raises no alarm over a first connection still being made', () => {
    renderBadge({ status: 'disconnected', isStale: false }, false)
    expect(screen.getByText('Connecting.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

it('reads midnight as 00, not 24 or 12', () => {
  expect(formatClock(new Date(2026, 0, 5, 0, 5, 9).getTime())).toBe('00:05:09')
})
