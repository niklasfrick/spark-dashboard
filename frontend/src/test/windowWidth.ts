import { act } from '@testing-library/react'
import { vi } from 'vitest'

/**
 * A window whose width decides `max-width` queries, and can change. jsdom has
 * no `matchMedia`, so without this every query is false: a desktop.
 */
export function stubWindowWidth(initial: number): { resize: (width: number) => void } {
  let width = initial
  const listeners = new Set<() => void>()

  vi.stubGlobal('matchMedia', (query: string) => {
    const limit = /max-width: (\d+)px/.exec(query)
    return {
      get matches() {
        return limit !== null && width <= Number(limit[1])
      },
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }
  })

  return {
    resize(next) {
      width = next
      act(() => listeners.forEach((listener) => listener()))
    },
  }
}
