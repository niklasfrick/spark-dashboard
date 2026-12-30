import { describe, expect, it } from 'vitest'
import { chooseSite } from '../lib/site'

describe('which dashboard a page is', () => {
  it('is the private one where the server left the marker alone', () => {
    expect(chooseSite('private', '/').name).toBe('private')
    expect(chooseSite('private', '/pages/watch/watch').name).toBe('private')
    expect(chooseSite('private', '/publicity').name).toBe('private')
  })

  it.each(['/public', '/public/', '/public/pages/watch/watch'])(
    'is the editor of the public one at %s, on the private address alone',
    (pathname) => {
      expect(chooseSite('private', pathname).name).toBe('public-editor')
      expect(chooseSite('public', pathname).name).toBe('public-viewer')
    },
  )

  it('is the public one, which writes nothing, for any other marker and for none', () => {
    expect(chooseSite('public', '/').name).toBe('public-viewer')
    expect(chooseSite('Private', '/').name).toBe('public-viewer')
    expect(chooseSite(undefined, '/').name).toBe('public-viewer')
  })
})
