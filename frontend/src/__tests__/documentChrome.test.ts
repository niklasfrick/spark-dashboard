import { afterEach, describe, expect, it, vi } from 'vitest'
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
})

// iOS Safari paints the status bar, toolbar and overscroll from the document
// canvas and these meta tags. No project test surface can render iOS chrome,
// so the shipped document contract is the only assertable part.
describe('the document before the app loads', () => {
  it('follows the system until the operator picks a theme', () => {
    expect(openDocument({ systemIsDark: false })).toEqual({ theme: 'day', browserChrome: '#BABFC2' })
    expect(openDocument({ systemIsDark: true })).toEqual({ theme: 'night', browserChrome: '#0F1214' })
  })

  it('opens on the picked theme whatever the system says', () => {
    window.localStorage.setItem('spark-dashboard:theme', 'day')
    expect(openDocument({ systemIsDark: true }).theme).toBe('day')

    window.localStorage.setItem('spark-dashboard:theme', 'night')
    expect(openDocument({ systemIsDark: false }).theme).toBe('night')
  })

  it('loads nothing from another host', () => {
    expect(shippedHead.innerHTML).not.toMatch(/https?:/)
  })
})
