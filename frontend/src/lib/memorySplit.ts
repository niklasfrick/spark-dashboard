import type { GpuMetrics, MemoryMetrics } from '@/types/metrics'

/** The host's memory pool in bytes, divided the way the dashboard shows it. */
export interface MemoryParts {
  /** The GPU processes' estimated share. Null on a host with no GPU to estimate it from. */
  gpu: number | null
  /** What is used besides the GPU's share. */
  cpu: number
  /** Reclaimable cache. */
  cache: number
  /** Truly free. */
  free: number
}

/**
 * How the dashboard divides the host's memory pool: one definition, so the
 * history and everything rendering the pool agree about the split.
 */
export function memoryParts(memory: MemoryMetrics): MemoryParts {
  const gpu = memory.gpu_estimated_bytes
  const cache = Math.min(memory.cached_bytes, memory.available_bytes)

  return {
    gpu,
    cpu: Math.max(0, memory.used_bytes - (gpu ?? 0)),
    cache,
    free: Math.max(0, memory.available_bytes - cache),
  }
}

/** Used share of the host's memory pool, 0–100. Null for a pool of no size. */
export function memoryUsedPercent(memory: MemoryMetrics): number | null {
  return memory.total_bytes > 0 ? (memory.used_bytes / memory.total_bytes) * 100 : null
}

/**
 * A GPU's used share of its own memory, 0–100. Null when the device reports
 * no pool — NVML answers `NotSupported` for the unified-memory SoCs, where the
 * host memory panel is the one that has the numbers.
 */
export function gpuMemoryPercent(gpu: GpuMetrics): number | null {
  const { memory_used_bytes: used, memory_total_bytes: total } = gpu
  if (used === null || used === undefined || !total) return null
  return (used / total) * 100
}
