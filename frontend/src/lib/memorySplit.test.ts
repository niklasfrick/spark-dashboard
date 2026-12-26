import { describe, expect, it } from 'vitest'
import type { GpuMetrics, MemoryMetrics } from '@/types/metrics'
import { gpuMemoryPercent, memoryParts, memoryUsedPercent } from './memorySplit'

const MEMORY: MemoryMetrics = {
  total_bytes: 128,
  used_bytes: 64,
  available_bytes: 64,
  cached_bytes: 8,
  gpu_estimated_bytes: 24,
  gpu_memory_total_bytes: null,
  gpu_memory_used_bytes: null,
  is_unified: true,
}

describe('memoryParts', () => {
  it('splits the pool into parts that add up to it', () => {
    const { gpu, cpu, cache, free } = memoryParts(MEMORY)

    expect({ gpu, cpu, cache, free }).toEqual({ gpu: 24, cpu: 40, cache: 8, free: 56 })
    expect(gpu! + cpu + cache + free).toBe(MEMORY.total_bytes)
  })

  it('leaves the GPU share unknown on a host that estimates none', () => {
    expect(memoryParts({ ...MEMORY, gpu_estimated_bytes: null })).toMatchObject({
      gpu: null,
      cpu: 64,
    })
  })

  it('never goes below zero when the kernel’s figures overlap', () => {
    expect(
      memoryParts({ ...MEMORY, gpu_estimated_bytes: 80, cached_bytes: 100 }),
    ).toMatchObject({ cpu: 0, cache: 64, free: 0 })
  })
})

describe('memoryUsedPercent', () => {
  it('is the used share of the pool, and absent for a pool of no size', () => {
    expect(memoryUsedPercent(MEMORY)).toBe(50)
    expect(memoryUsedPercent({ ...MEMORY, total_bytes: 0 })).toBeNull()
  })
})

describe('gpuMemoryPercent', () => {
  const gpu = (used: number | null, total: number | null | undefined) =>
    ({ memory_used_bytes: used, memory_total_bytes: total }) as GpuMetrics

  it('is the used share of the device’s own pool', () => {
    expect(gpuMemoryPercent(gpu(6, 24))).toBe(25)
  })

  it('is absent on a GPU that reports no pool of its own', () => {
    // The unified-memory SoCs: NVML answers NotSupported, and the host memory
    // panel is the one with the numbers. A zero here would be a lie.
    expect(gpuMemoryPercent(gpu(6, null))).toBeNull()
    expect(gpuMemoryPercent(gpu(null, 24))).toBeNull()
    expect(gpuMemoryPercent(gpu(6, undefined))).toBeNull()
  })

  it('does not divide by a pool of zero bytes', () => {
    expect(gpuMemoryPercent(gpu(6, 0))).toBeNull()
  })
})
