import { describe, it, expect } from 'vitest'
import indexHtml from '../../index.html?raw'

// `?raw` reads the shipped index.html verbatim; `new URL(..., import.meta.url)`
// cannot, because vitest serves this module over a non-file URL.
const documentHead = new DOMParser().parseFromString(indexHtml, 'text/html')

const metaContent = (name: string) =>
  documentHead.querySelector(`meta[name="${name}"]`)?.getAttribute('content')

// iOS Safari paints the status bar, toolbar and overscroll from the document
// canvas and these meta tags. No project test surface can render iOS chrome,
// so the shipped document contract is the only assertable part: the app is
// dark-only and its surface is #08080a, and the head must say exactly that.
describe('document chrome', () => {
  it('paints the browser chrome in the app surface color', () => {
    expect(metaContent('theme-color')).toBe('#08080a')
  })

  it('declares the document dark-only', () => {
    expect(metaContent('color-scheme')).toBe('dark')
  })
})
