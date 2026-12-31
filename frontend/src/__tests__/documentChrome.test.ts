import { createElement } from 'react'
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePageColors } from '@/hooks/useColors'
import { SiteContext } from '@/hooks/useSite'
import { resolveTheme } from '@/lib/color/resolve'
import { DASHBOARD_SCHEMA_VERSION } from '@/lib/dashboard/schema'
import { changeColors, type DashboardColors } from '@/lib/dashboard/colors'
import { PRIVATE_SITE, PUBLIC_EDITOR_SITE } from '@/lib/site'
import indexHtml from '../../index.html?raw'

// `?raw` reads the shipped file verbatim; `new URL(..., import.meta.url)`
// cannot, because vitest serves this module over a non-file URL.
const shippedHead = new DOMParser().parseFromString(indexHtml, 'text/html').head

/** Loads the shipped head into this document and runs its inline script, as a
 *  browser does before the first paint. */
function openDocument({ systemIsDark }: { systemIsDark: boolean }) {
  vi.stubGlobal('matchMedia', () => ({ matches: systemIsDark }))
  document.head.innerHTML = shippedHead.innerHTML
  new Function(shippedHead.querySelector('script:not([src])')!.textContent!)()
  return {
    theme: document.documentElement.dataset.theme,
    browserChrome: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.head.innerHTML = ''
  delete document.documentElement.dataset.theme
  document.documentElement.removeAttribute('style')
  window.history.replaceState(null, '', '/')
})

/** The page color of the default preset. */
const page = (theme: 'day' | 'night') => resolveTheme(undefined, theme).tokens.page

/** What an earlier visit to a dashboard with these colors left behind: only what
 *  the browser keeps. */
function visited(colors: DashboardColors | undefined, site = PRIVATE_SITE) {
  renderHook(() => usePageColors({ version: DASHBOARD_SCHEMA_VERSION, colors, pages: [] }), {
    wrapper: ({ children }) => createElement(SiteContext, { value: site }, children),
  }).unmount()
  document.documentElement.removeAttribute('style')
}

// iOS Safari paints the status bar, toolbar and overscroll from the document
// canvas and these meta tags. No project test surface can render iOS chrome,
// so the shipped document contract is the only assertable part.
describe('the document before the app loads', () => {
  it('follows the system until the operator picks a theme', () => {
    expect(openDocument({ systemIsDark: false })).toEqual({
      theme: 'day',
      browserChrome: page('day'),
    })
    expect(openDocument({ systemIsDark: true })).toEqual({
      theme: 'night',
      browserChrome: page('night'),
    })
  })

  it('opens on the picked theme whatever the system says', () => {
    window.localStorage.setItem('spark-dashboard:theme', 'day')
    expect(openDocument({ systemIsDark: true }).theme).toBe('day')

    window.localStorage.setItem('spark-dashboard:theme', 'night')
    expect(openDocument({ systemIsDark: false }).theme).toBe('night')
  })

  it.each(['day', 'night'] as const)('wears the colors of the last visit by %s', (theme) => {
    const colors = changeColors(undefined, { ground: '#0000FF' })
    const { tokens } = resolveTheme(colors, theme)
    expect(tokens.page).not.toBe(page(theme))
    visited(colors)

    expect(openDocument({ systemIsDark: theme === 'night' }).browserChrome).toBe(tokens.page)
    for (const [token, color] of Object.entries(tokens)) {
      expect(document.documentElement.style.getPropertyValue(`--${token}`), token).toBe(color)
    }
  })

  it('tells the colors of the private dashboard from those of the public one', () => {
    const blue = changeColors(undefined, { ground: '#0000FF' })
    const green = changeColors(undefined, { ground: '#00FF00' })
    const opened = (pathname: string) => {
      window.history.replaceState(null, '', pathname)
      return openDocument({ systemIsDark: false }).browserChrome
    }
    visited(blue)
    visited(green, PUBLIC_EDITOR_SITE)

    expect(opened('/')).toBe(resolveTheme(blue, 'day').tokens.page)
    expect(opened('/pages/watch')).toBe(resolveTheme(blue, 'day').tokens.page)
    expect(opened('/public')).toBe(resolveTheme(green, 'day').tokens.page)
    expect(opened('/public/pages/show')).toBe(resolveTheme(green, 'day').tokens.page)
  })

  it('leaves the default colors to the stylesheet, also once others are given up', () => {
    visited(changeColors(undefined, { ground: '#0000FF' }))
    visited(undefined)

    expect(openDocument({ systemIsDark: false }).browserChrome).toBe(page('day'))
    expect(document.documentElement.getAttribute('style')).toBeNull()
  })

  it.each(['{', 'null', '"text"', '{"day":null}'])('opens where %s is kept for colors', (kept) => {
    window.localStorage.setItem('spark-dashboard:colors-cache', kept)
    expect(openDocument({ systemIsDark: false })).toEqual({
      theme: 'day',
      browserChrome: page('day'),
    })
  })

  // The server looks for this text to write `public` into it.
  it('has the marker of its address in it once, word for word', () => {
    expect(indexHtml.split('<meta name="spark-dashboard-site" content="private" />')).toHaveLength(2)
  })

  it('has icons for a browser tab and for a home screen, and their files are there', () => {
    const files = Object.keys(import.meta.glob('../../public/*'))
    const icon = (rel: string) => shippedHead.querySelector(`link[rel="${rel}"]`)
    for (const rel of ['icon', 'apple-touch-icon']) {
      expect(files, rel).toContain(`../../public${icon(rel)?.getAttribute('href')}`)
    }
  })

  it('loads nothing from another host', () => {
    expect(shippedHead.innerHTML).not.toMatch(/https?:/)
  })
})
