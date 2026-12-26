import { Select } from '@/components/ui/controls'
import { isLatencyMode, type LatencyMode } from '@/lib/latencyMode'

const OPTIONS: { value: LatencyMode; label: string }[] = [
  { value: 'avg', label: 'Average' },
  { value: 'p50', label: 'p50' },
  { value: 'p95', label: 'p95' },
  { value: 'p99', label: 'p99' },
]

interface LatencyModeControlProps {
  mode: LatencyMode
  onModeChange: (next: LatencyMode) => void
}

/** Which latency statistic every panel shows. */
export function LatencyModeControl({ mode, onModeChange }: LatencyModeControlProps) {
  return (
    <Select
      className="shrink-0"
      aria-label="Statistic display mode"
      value={mode}
      options={OPTIONS}
      onChange={(event) => {
        if (isLatencyMode(event.target.value)) onModeChange(event.target.value)
      }}
    />
  )
}
