import { expect } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import App from '@/App'
import { SiteContext } from '@/hooks/useSite'
import { chooseSite } from '@/lib/site'
import { configurationResponse, type FetchMock } from './configurationServer'

/**
 * Opens the application as main.tsx does: on the address that serves the shell
 * with this marker. Settles the configuration it loads.
 */
export async function renderSite(
  marker: 'private' | 'public',
  pathname: string,
  fetchMock: FetchMock,
): Promise<void> {
  window.history.replaceState(null, '', pathname)
  render(
    <SiteContext value={chooseSite(marker, pathname)}>
      <App />
    </SiteContext>,
  )
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  await act(() => configurationResponse(fetchMock))
}
