/** The limits a reading is judged by. The colours are in `index.css`. */
export const THRESHOLDS = {
  gpuTemp: { warning: 70, critical: 85 },
  gpuPower: { warning: 80, critical: 95 },
  cpuUsage: { warning: 80, critical: 95 },
  // A unified host with a model loaded sits at 86 % by design.
  memoryUsage: { warning: 90, critical: 95 },
  kvCache: { warning: 70, critical: 90 },
} as const
