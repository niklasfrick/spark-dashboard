import { useEffect, useMemo } from 'react'
import { useEngineNames } from '@/hooks/useEngineNames'
import { useEngineRotationSetting } from '@/hooks/useEngineRotationSetting'
import { useLatencyMode } from '@/hooks/useLatencyMode'
import { useLatestSnapshot, useMetricsStore } from '@/hooks/useMetricsStore'
import { usePageSelection } from '@/hooks/usePageSelection'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { AlarmList, type Alarm } from './AlarmList'
import { pageAlarms } from './grid/panels/pageAlarms'
import type { LimitsSummary } from './StatusDot'

/** The alarms of a page's panels. Reads every snapshot itself, so that nothing
 *  above it has to. */
export function PageAlarms({
  panels,
  onJump,
  onLimitsChange,
}: {
  panels: readonly DashboardPanel[]
  onJump: (panelId: string) => void
  /** What the alarms come to, for the status dot. Not called for a new reading,
   *  and null while there is nothing to go by. */
  onLimitsChange?: (limits: LimitsSummary | null) => void
}) {
  const store = useMetricsStore()
  const snapshot = useLatestSnapshot()
  const { chosen, source, selectEngine } = usePageSelection()
  const [statistic] = useLatencyMode()
  const names = useEngineNames()
  const [rotation] = useEngineRotationSetting()

  const now = JSON.stringify(
    snapshot &&
      pageAlarms(panels, {
        store,
        snapshot,
        chosen,
        source,
        statistic,
        names,
        rotating: rotation !== null,
      }),
  )
  // The same list while it says the same: a new one has the header measure it.
  const alarms = useMemo(() => JSON.parse(now) as Alarm[] | null, [now])

  const outside = alarms?.length
  const critical = alarms?.some(({ level }) => level === 'critical')
  useEffect(() => {
    if (outside === undefined) return
    onLimitsChange?.({ outside, worst: critical ? 'critical' : outside > 0 ? 'warning' : null })
    return () => onLimitsChange?.(null)
  }, [outside, critical, onLimitsChange])

  // Before the first values nothing is known to be within its limits.
  return (
    alarms && (
      <AlarmList
        alarms={alarms}
        onJump={({ panelId, engine }) => {
          if (engine) selectEngine({ kind: 'engine', endpoint: engine })
          onJump(panelId)
        }}
      />
    )
  )
}
