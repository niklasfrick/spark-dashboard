import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useLastViewedPage } from '../hooks/useLastViewedPage'

const KEY = 'spark-dashboard:last-page'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useLastViewedPage', () => {
  it('returns the page this browser opened last', () => {
    window.localStorage.setItem(KEY, 'training')

    const { result } = renderHook(() => useLastViewedPage(null))

    expect(result.current).toBe('training')
  })

  it('records the page being viewed for the next visit', () => {
    const { result } = renderHook(() => useLastViewedPage('wall'))

    expect(result.current).toBe('wall')
    expect(window.localStorage.getItem(KEY)).toBe('wall')
  })

  it('records nothing while no page is being viewed', () => {
    renderHook(() => useLastViewedPage(null))

    expect(window.localStorage.getItem(KEY)).toBeNull()
  })

  it('treats an empty stored value as no page at all', () => {
    window.localStorage.setItem(KEY, '')

    const { result } = renderHook(() => useLastViewedPage(null))

    expect(result.current).toBeNull()
  })

  it('remembers nothing when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })

    const { result } = renderHook(() => useLastViewedPage(null))

    expect(result.current).toBeNull()
  })

  it('still returns the page for this session when storage cannot be written', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded')
    })

    const { result, rerender } = renderHook(({ viewing }) => useLastViewedPage(viewing), {
      initialProps: { viewing: 'wall' as string | null },
    })
    rerender({ viewing: null })

    expect(result.current).toBe('wall')
  })
})
