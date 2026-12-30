import { createContext, useContext, useLayoutEffect, useMemo, useState } from 'react'
import { resolveTheme, type ResolvedTheme } from '@/lib/color/resolve'
import type { DashboardColors } from '@/lib/dashboard/colors'
import type { DashboardDocument } from '@/lib/dashboard/schema'
import { useSite } from './useSite'
import { useTheme } from './useTheme'

/** The colors everything below is drawn in. */
export interface PageColors {
  /** What the operator chose. Undefined is the default preset as it is. */
  colors: DashboardColors | undefined
  /** The same without a preview: what is stored. */
  stored: DashboardColors | undefined
  /** The theme on screen, in those colors. */
  theme: ResolvedTheme
  /** Shows other colors on the whole page without storing them. Null goes back
   *  to the stored ones. */
  preview: (draft: DashboardColors | null) => void
}

export const ColorsContext = createContext<PageColors>({
  colors: undefined,
  stored: undefined,
  theme: resolveTheme(undefined, 'day'),
  preview: () => {},
})

export function useColors(): PageColors {
  return useContext(ColorsContext)
}

/**
 * The colors of the stored document, or of a preview, put on `<html>` for every
 * element and on the browser's own bars. For the one component that holds the
 * document. A null document has not loaded yet, and leaves the page in what
 * index.html put on it.
 */
export function usePageColors(document: DashboardDocument | null): PageColors {
  const cacheKey = `${useSite().storagePrefix}:colors-cache`
  const [draft, preview] = useState<DashboardColors | null>(null)
  const [name] = useTheme()
  const stored = document?.colors
  const colors = draft ?? stored
  const theme = useMemo(() => resolveTheme(colors, name), [colors, name])
  const loaded = document !== null

  useLayoutEffect(() => {
    if (loaded) wear(theme)
  }, [loaded, theme])
  useLayoutEffect(() => {
    if (loaded) keepForNextLoad(cacheKey, stored)
  }, [loaded, cacheKey, stored])

  return useMemo(() => ({ colors, stored, theme, preview }), [colors, stored, theme])
}

function wear({ tokens, accentAsEdge }: ResolvedTheme): void {
  const root = window.document.documentElement
  for (const [token, color] of Object.entries(tokens)) root.style.setProperty(`--${token}`, color)
  root.toggleAttribute('data-accent-edge', accentAsEdge)
  window.document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', tokens.page)
}

/** What the script in index.html puts on the page before the document is here.
 *  The stylesheet has the default. */
function keepForNextLoad(key: string, colors: DashboardColors | undefined): void {
  try {
    if (colors) {
      const tokens = (name: 'day' | 'night') => resolveTheme(colors, name).tokens
      const both = { day: tokens('day'), night: tokens('night') }
      window.localStorage.setItem(key, JSON.stringify(both))
    } else {
      window.localStorage.removeItem(key)
    }
  } catch {
    // Without storage the next load shows the default colors for a moment.
  }
}
