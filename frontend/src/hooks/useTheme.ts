import { useLayoutEffect, useSyncExternalStore } from 'react'
import { storedSetting } from '@/lib/storedSetting'
import { useMediaQuery } from './useMediaQuery'

export type Theme = 'day' | 'night'

/** `--page` of each theme, for the browser chrome, which reads no CSS variable. */
const PAGE_COLOR: Record<Theme, string> = { day: '#BABFC2', night: '#0F1214' }

/** Null until the operator picks one. The script in index.html reads the same key. */
const setting = storedSetting<Theme | null>(
  'spark-dashboard:theme',
  (raw) => (raw === 'day' || raw === 'night' ? raw : null),
  String,
)

/**
 * The theme on screen, and the means to pick one. It follows the system until
 * the operator picks, and the browser keeps the pick.
 */
export function useTheme(): [Theme, (next: Theme) => void] {
  const choice = useSyncExternalStore(setting.subscribe, setting.read)
  const systemIsDark = useMediaQuery('(prefers-color-scheme: dark)')
  const theme = choice ?? (systemIsDark ? 'night' : 'day')

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', PAGE_COLOR[theme])
  }, [theme])

  return [theme, setting.choose]
}
