// Registered as `setupFiles` for both the jsdom and the browser project.
//
// `@testing-library/jest-dom/vitest` adds the DOM matchers (`toBeInTheDocument`,
// `toHaveAttribute`, `toHaveStyle`, …) to vitest's `expect` and augments its
// types, so specs assert on what the DOM says rather than on null-ness.
import '@testing-library/jest-dom/vitest'

import { afterAll, afterEach } from 'vitest'

// jsdom only provides localStorage for non-opaque origins, and on Node >= 25
// vitest's jsdom environment ends up exposing a broken stub for it: the getter
// returns an empty object with no methods, so the whole suite dies in the
// cleanup below on a TypeError that points nowhere near the real cause. When
// the native API is unusable, repair the environment's Storage surface with an
// in-memory implementation. The methods go on Storage.prototype rather than as
// own properties of a stub, so specs that mock Storage.prototype methods (the
// storage-denied tests) mock and restore the very implementations in use. On
// working environments (CI's Node 24, real browsers) this check passes and
// nothing is replaced.
if (
  typeof window !== 'undefined' &&
  typeof window.localStorage?.getItem !== 'function'
) {
  const memory = new Map<string, string>()
  Storage.prototype.getItem = function getItem(key: string) {
    return memory.get(String(key)) ?? null
  }
  Storage.prototype.setItem = function setItem(key: string, value: string) {
    memory.set(String(key), value)
  }
  Storage.prototype.removeItem = function removeItem(key: string) {
    memory.delete(String(key))
  }
  Storage.prototype.clear = function clear() {
    memory.clear()
  }
  Storage.prototype.key = function key(index: number) {
    return Array.from(memory.keys())[index] ?? null
  }
  Object.defineProperty(Storage.prototype, 'length', {
    configurable: true,
    get: () => memory.size,
  })
  const storage = Object.create(Storage.prototype)
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get: () => storage,
  })
}

// jsdom lays nothing out, so it has nowhere to scroll to and no such method.
Element.prototype.scrollIntoView ??= () => {}

// Browser storage belongs to the browser, not to one spec. Without this, a page
// one spec opened would be the page the next spec's root returns to.
afterEach(() => {
  window.localStorage.clear()
})

// Recharts' store (RTK autoBatchEnhancer) races each frame against a real 100 ms
// timer, and whichever fires calls `cancelAnimationFrame`. Outlive that timer
// before jsdom is torn down and takes the global with it. `setTimeout` is taken
// here, ahead of any spec's fake timers.
const realSetTimeout = globalThis.setTimeout
afterAll(() => new Promise<void>((resolve) => realSetTimeout(resolve, 100)))
