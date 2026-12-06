import { afterEach, describe, expect, it, vi } from 'vitest'
import { READ_ONLY_HEADER } from '../lib/dashboard/client'
import { RETENTION_URL, resetRetention, type RetentionTarget } from '../lib/retention'
import type { ModelInfo } from '../types/metrics'

function respondWith(response: Response | Promise<Response>) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(response),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function model(name: string): ModelInfo {
  return {
    name,
    parameter_size: null,
    quantization: null,
    precision: null,
    tensor_type: null,
    model_type: null,
    pipeline_tag: null,
    hf_org: null,
    avatar_url: null,
  }
}

const QWEN: RetentionTarget = {
  engine_type: 'Vllm',
  endpoint: 'http://localhost:8000',
  model: model('Qwen/Qwen3-8B'),
}

function sent(fetchMock: ReturnType<typeof respondWith>) {
  const [url, init] = fetchMock.mock.calls[0]
  const parsed = new URL(url, 'http://dashboard.test')
  return { method: init?.method, path: parsed.pathname, query: parsed.searchParams }
}

const writable = { [READ_ONLY_HEADER]: 'false' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('resetRetention', () => {
  it('deletes the retention of the model the snapshot names', async () => {
    const fetchMock = respondWith(new Response(null, { status: 204, headers: writable }))

    expect(await resetRetention(QWEN)).toBe('reset')

    const { method, path, query } = sent(fetchMock)
    expect(method).toBe('DELETE')
    expect(path).toBe(RETENTION_URL)
    expect(Object.fromEntries(query)).toEqual({
      engine_type: 'Vllm',
      endpoint: 'http://localhost:8000',
      model: 'Qwen/Qwen3-8B',
    })
  })

  it('carries an endpoint and a model name intact, whatever characters they hold', async () => {
    // Slashes, a query, a fragment, a plus and a space.
    const fetchMock = respondWith(new Response(null, { status: 204, headers: writable }))
    const endpoint = 'http://10.0.0.5:8000/v1?key=a&engine_type=Sglang#top'
    const name = 'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M+draft v2'

    await resetRetention({ engine_type: 'LlamaCpp', endpoint, model: model(name) })

    const { query } = sent(fetchMock)
    expect([...query]).toEqual([
      ['engine_type', 'LlamaCpp'],
      ['endpoint', endpoint],
      ['model', name],
    ])
  })

  it('leaves the model out for an engine whose model has no name', async () => {
    const fetchMock = respondWith(new Response(null, { status: 204, headers: writable }))

    await resetRetention({ ...QWEN, model: null })

    const { query } = sent(fetchMock)
    expect(query.has('model')).toBe(false)
    expect(query.get('endpoint')).toBe('http://localhost:8000')
  })

  it('reports read-only when the instance cannot write at all', async () => {
    respondWith(
      new Response('Retention storage is read-only', {
        status: 503,
        headers: { [READ_ONLY_HEADER]: 'true' },
      }),
    )

    expect(await resetRetention(QWEN)).toBe('read-only')
  })

  it('reports a failure when the server could not store the reset', async () => {
    respondWith(
      new Response('Failed to store the retention reset', { status: 500, headers: writable }),
    )

    expect(await resetRetention(QWEN)).toBe('failed')
  })

  it('reports a failure, rather than throwing, when the server is never reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    )

    expect(await resetRetention(QWEN)).toBe('failed')
  })
})
