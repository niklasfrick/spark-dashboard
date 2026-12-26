import { ArcGauge } from '@/components/gauges/ArcGauge'
import { HBar } from '@/components/gauges/HBar'
import { TimeSeriesChart } from '@/components/charts/TimeSeriesChart'
import { gpuLabel } from './gpuLabel'
import { GpuPanelNotice, PanelNotice } from './PanelNotice'
import { HardwarePanelBody } from './HardwarePanelBody'
import { useGpuPanelSeries } from './useGpuPanel'
import type { PanelContentProps } from '../panelRegistry'

/** One GPU's utilization: gauge plus trend over the panel's own window. */
export function GpuUtilizationPanel({ panel }: PanelContentProps) {
  const { resolution, data } = useGpuPanelSeries(panel, 'gpuUtil')
  if (resolution.status !== 'resolved') return <GpuPanelNotice resolution={resolution} />

  const value = resolution.gpu.utilization_percent
  if (value === null) return <PanelNotice state="Not reported">This GPU does not report its utilization.</PanelNotice>

  const label = gpuLabel(resolution, 'GPU Util')

  return (
    <HardwarePanelBody
      device={resolution.gpu.name}
      compact={<HBar value={value} label={label} unit="%" />}
      gauge={(sizePx) => <ArcGauge value={value} label={label} unit="%" size={sizePx} />}
      chart={
        <TimeSeriesChart window={panel.window} data={data} yDomain={[0, 100]} unit="%" seriesLabel="GPU" />
      }
    />
  )
}
