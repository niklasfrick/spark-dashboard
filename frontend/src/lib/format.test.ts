import { describe, expect, it } from 'vitest'
import { formatCompactTokens } from './format'

describe('formatCompactTokens', () => {
  it('promotes a value when rounding reaches 1000 of its unit', () => {
    expect(formatCompactTokens(999950)).toBe('1M')
    expect(formatCompactTokens(999949)).toBe('999.9K')
    expect(formatCompactTokens(500000)).toBe('500K')
  })
})
