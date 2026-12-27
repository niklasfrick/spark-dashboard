import { useLayoutEffect, useSyncExternalStore } from 'react'
import type { Theme } from '@/lib/color/oklch'
import { storedSetting } from '@/lib/storedSetting'
import { useMediaQuery } from './useMediaQuery'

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
  }, [theme])

  return [theme, setting.choose]
}
