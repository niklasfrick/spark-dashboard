/**
 * A stand-in for the dashboard-configuration endpoint, shared by every spec
 * that drives the application through the fetch seam.
 *
 * It answers the way `src/server.rs` does — 204 for nothing stored, the bytes
 * verbatim otherwise, and the read-only header on every response, with the public
 * dashboard's port while there is one — so a spec describes what the server said
 * rather than how `fetch` is shaped. One copy,
 * because two stubs of the same endpoint under the same name and different
 * signatures is how the specs drift from the contract they encode.
 */

import { vi } from 'vitest'
import { PUBLIC_PORT_HEADER, READ_ONLY_HEADER } from '@/lib/dashboard/client'

/** Typed with fetch's own signature, so recorded calls read as URL plus init. */
export type FetchMock = ReturnType<
  typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>
>

export interface ConfigurationServerOptions {
  /** The stored document's bytes, or null for "nothing stored" (204). */
  document?: string | null
  /** The port of the public dashboard. Without one there is no such document. */
  publicPort?: number
  /** The public dashboard's document, as the private address serves it. */
  publicDocument?: string | null
  /** What the state directory reports; sets the header on every response. */
  readOnly?: boolean
  /** Overrides the read's status — 500 for a document the server cannot read. */
  getStatus?: number
  /** The write's status: 204 stored, 503 read-only, 413 too large, 500 failed. */
  putStatus?: number
  /** The reset's status: 204 removed, 503 read-only, 500 failed. */
  deleteStatus?: number
}

/**
 * Installs the stub as the global `fetch` and hands it back for assertions.
 *
 * It **holds what was written**, the way the real server does: an accepted write
 * is what a later read returns, and an accepted reset makes reads report nothing
 * stored again. A stub that answered from the original bytes forever would let a
 * spec claim a round trip it never made.
 */
export function serveConfiguration(options: ConfigurationServerOptions = {}): FetchMock {
  const {
    document = null,
    publicPort,
    publicDocument = null,
    readOnly = false,
    getStatus,
    putStatus = 204,
    deleteStatus = 204,
  } = options
  const headers = {
    [READ_ONLY_HEADER]: String(readOnly),
    ...(publicPort && { [PUBLIC_PORT_HEADER]: String(publicPort) }),
  }
  const documents = new Map([['/api/dashboard', document]])
  if (publicPort) documents.set('/api/public-dashboard', publicDocument)

  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const stored = documents.get(url)
    if (stored === undefined) return Promise.resolve(new Response('not found', { status: 404 }))
    if (init?.method === 'PUT') {
      if (accepted(putStatus)) documents.set(url, String(init.body))
      return Promise.resolve(new Response(null, { status: putStatus, headers }))
    }
    if (init?.method === 'DELETE') {
      if (accepted(deleteStatus)) documents.set(url, null)
      return Promise.resolve(new Response(null, { status: deleteStatus, headers }))
    }
    if (getStatus !== undefined && getStatus !== 200) {
      return Promise.resolve(
        new Response('the server could not read it', { status: getStatus, headers }),
      )
    }
    return Promise.resolve(
      stored === null
        ? new Response(null, { status: 204, headers })
        : new Response(stored, { status: 200, headers }),
    )
  })

  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** Whether the server took it — anything but 2xx leaves the document alone. */
function accepted(status: number): boolean {
  return status >= 200 && status < 300
}

/** Installs a `fetch` that never reaches the server at all. */
export function serveNothing(): FetchMock {
  const fetchMock = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** The bodies of every write the code under test issued, in order. */
export function configurationWrites(fetchMock: FetchMock): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'PUT')
    .map(([, init]) => String(init?.body))
}

/** Every request the code under test issued, as `GET /api/dashboard`, in order. */
export function configurationRequests(fetchMock: FetchMock): string[] {
  return fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`)
}

/** How many resets the code under test issued. */
export function configurationResets(fetchMock: FetchMock): number {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE').length
}

/**
 * Settles the configuration request and the render of whatever came back.
 *
 * Specs that expect no banner settle exactly the way the ones that expect a
 * banner do, so a silent case cannot pass merely by asserting before the answer
 * arrived.
 */
export async function configurationResponse(fetchMock: FetchMock): Promise<void> {
  await (fetchMock.mock.results[0]?.value as Promise<Response> | undefined)?.catch(() => undefined)
}
