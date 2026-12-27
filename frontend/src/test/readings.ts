import type { SeriesReading } from '@/lib/dashboard/readings'

/** One reading for a spec to vary: GPU utilization at 42 %. */
export function makeReading(over: Partial<SeriesReading> = {}): SeriesReading {
  return {
    id: 'utilization',
    label: 'Utilization',
    unit: 'percent',
    now: { state: 'value', value: 42 },
    max: 100,
    history: 'gpuUtil',
    charted: true,
    limits: null,
    targets: [],
    detail: null,
    awaited: false,
    quiet: false,
    headline: false,
    part: false,
    color: 1,
    ...over,
  }
}
