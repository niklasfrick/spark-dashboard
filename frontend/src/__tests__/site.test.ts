import { describe, expect, it } from 'vitest'
import { chooseSite } from '../lib/site'

describe('which dashboard a page is', () => {
  it('is the private one where the server left the marker alone', () => {
    expect(chooseSite('private').name).toBe('private')
  })

  it('is the public one, which writes nothing, for any other marker and for none', () => {
    expect(chooseSite('public').name).toBe('public-viewer')
    expect(chooseSite('Private').name).toBe('public-viewer')
    expect(chooseSite(undefined).name).toBe('public-viewer')
  })
})
