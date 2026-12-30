import type { DashboardSite } from './site'

/**
 * One setting this browser keeps: in `localStorage`, and in no dashboard
 * configuration, since it is about this screen rather than about what everyone
 * sees (ADR-0003).
 *
 * It lives outside React so every component that shows it reads one value.
 * `subscribe` and `read` are what `useSyncExternalStore` takes. The listeners
 * tell this tab that the value changed, which storage events do not do for the
 * tab that wrote it.
 */
export function storedSetting<T>(
  key: string,
  parse: (raw: string | null) => T,
  serialize: (value: T) => string,
) {
  const listeners = new Set<() => void>()
  /** The value, held here only while storage cannot hold it. */
  let unstored: { value: T } | null = null

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    read(): T {
      if (unstored) return unstored.value
      try {
        return parse(window.localStorage.getItem(key))
      } catch {
        return parse(null)
      }
    },
    choose(value: T): void {
      try {
        window.localStorage.setItem(key, serialize(value))
        unstored = null
      } catch {
        // Storage errors (private mode, quota) cost the choice its persistence,
        // not its effect: it still holds for the rest of this session.
        unstored = { value }
      }
      for (const listener of listeners) listener()
    },
  }
}

/**
 * Such a setting for each site, because two of them can share this browser's
 * storage, and what is chosen on one must not change the other.
 */
export function siteSetting<T>(
  name: string,
  parse: (raw: string | null) => T,
  serialize: (value: T) => string,
) {
  const settings = new Map<string, ReturnType<typeof storedSetting<T>>>()
  return ({ storagePrefix }: DashboardSite) => {
    const known = settings.get(storagePrefix)
    if (known) return known
    const setting = storedSetting(`${storagePrefix}:${name}`, parse, serialize)
    settings.set(storagePrefix, setting)
    return setting
  }
}
