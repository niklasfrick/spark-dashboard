import { ArcGauge } from '@/components/gauges/ArcGauge'
import { HBar } from '@/components/gauges/HBar'
import { MetricRow } from '@/components/MetricRow'
import { TimeSeriesChart } from '@/components/charts/TimeSeriesChart'
import { THRESHOLDS } from '@/lib/theme'
import { gpuLabel } from './gpuLabel'
import { GpuPanelNotice, PanelNotice } from './PanelNotice'
import { HardwarePanelBody } from './HardwarePanelBody'
import { useGpuPanelSeries } from './useGpuPanel'
import type { PanelContentProps } from '../panelRegistry'

/**
 * One GPU's power draw. The gauge fills against the GPU's power limit, else
 * against the highest draw the server has seen from it, which the panel names
 * as the peak. A GPU with neither has no full scale to fill against, so its
 * draw reads as a number, the way the clock panel reads.
 */
export function GpuPowerPanel({ panel }: PanelContentProps) {
  const { resolution, data } = useGpuPanelSeries(panel, 'gpuPower')
  if (resolution.status !== 'resolved') return <GpuPanelNotice resolution={resolution} />

  const { gpu } = resolution
  if (gpu.power_watts === null) return <PanelNotice>This GPU does not report its power draw.</PanelNotice>

  const watts = Math.round(gpu.power_watts)
  const label = gpuLabel(resolution, 'GPU Power')
  const chart = <TimeSeriesChart data={data} unit="W" seriesLabel="Power" />

  const fullScale = gpu.power_limit_watts ?? gpu.power_peak_watts ?? null
  if (fullScale === null) {
    return (
      <HardwarePanelBody
        device={gpu.name}
        compact={<MetricRow label={label} value={String(watts)} unit="W" />}
        gauge={(sizePx) => (
          <div
            className="flex flex-col items-center justify-center shrink-0"
            style={{ width: sizePx, height: sizePx }}
          >
            <span className="text-sm 2xl:text-base font-bold text-zinc-100 font-mono">{watts} W</span>
          </div>
        )}
        chart={chart}
      />
    )
  }

  const percent = (gpu.power_watts / fullScale) * 100
  // A GPU at its own peak is at no limit, so only a real limit gets the
  // warning colours.
  const byPeak = gpu.power_limit_watts === null
  const thresholds = byPeak ? undefined : THRESHOLDS.gpuPower
  const gaugeLabel = byPeak ? `${label} · ${Math.round(fullScale)} W peak` : label

  return (
    <HardwarePanelBody
      device={gpu.name}
      compact={
        <HBar
          value={percent}
          label={gaugeLabel}
          unit="W"
          thresholds={thresholds}
          displayValue={watts}
        />
      }
      gauge={(sizePx) => (
        <ArcGauge
          value={percent}
          label={gaugeLabel}
          unit="W"
          thresholds={thresholds}
          displayValue={watts}
          size={sizePx}
        />
      )}
      chart={chart}
    />
  )
}
