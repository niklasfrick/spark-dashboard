import { describe, it, expect } from 'vitest'
import { THRESHOLDS } from '../lib/theme'

describe('theme', () => {
  it('judges the GPU temperature at 70 and 85 °C', () => {
    expect(THRESHOLDS.gpuTemp).toEqual({ warning: 70, critical: 85 })
  })
})
