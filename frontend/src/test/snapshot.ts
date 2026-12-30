import type { MetricsSnapshot } from '../types/metrics'

/**
 * A valid snapshot stamped `ts`, for specs that need frames the store can
 * ingest rather than particular values: one GPU at `util` percent, no engines.
 */
export function snapshotAt(ts: number, util = 10): MetricsSnapshot {
  return {
    timestamp_ms: ts,
    gpu: {
      index: 0,
      name: 'GPU 0',
      utilization_percent: util,
      memory_total_bytes: null,
      memory_used_bytes: null,
      temperature_celsius: 40,
      power_watts: null,
      power_limit_watts: null,
      clock_graphics_mhz: null,
      clock_sm_mhz: null,
      clock_memory_mhz: null,
      fan_speed_percent: null,
      pcie_rx_bytes_per_sec: null,
      pcie_tx_bytes_per_sec: null,
    },
    cpu: { name: 'CPU', aggregate_percent: 25, per_core: [] },
    memory: {
      total_bytes: 128,
      display_total_bytes: 128,
      used_bytes: 64,
      available_bytes: 64,
      cached_bytes: 8,
      swap_total_bytes: 0,
      swap_used_bytes: 0,
      pressure_some_avg10_percent: 0,
      gpu_estimated_bytes: null,
      gpu_memory_total_bytes: null,
      gpu_memory_used_bytes: null,
      is_unified: false,
    },
    disk: { name: 'disk', read_bytes_per_sec: 1, write_bytes_per_sec: 2 },
    network: { name: 'net', rx_bytes_per_sec: 3, tx_bytes_per_sec: 4 },
    engines: [],
    gpu_events: [],
  }
}
