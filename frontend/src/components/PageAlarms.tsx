import { useMemo } from 'react'
import { useLatencyMode } from '@/hooks/useLatencyMode'
import { useLatestSnapshot, useMetricsStore } from '@/hooks/useMetricsStore'
import { usePageSelection } from '@/hooks/usePageSelection'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { AlarmList, type Alarm } from './AlarmList'
import { pageAlarms } from './grid/panels/pageAlarms'

/** The alarms of a page's panels. Reads every snapshot itself, so that nothing
 *  above it has to. */
export function PageAlarms({
  panels,
  onJump,
}: {
  panels: readonly DashboardPanel[]
  onJump: (panelId: string) => void
}) {
  const store = useMetricsStore()
  const snapshot = useLatestSnapshot()
  const { chosen, source } = usePageSelection()
  const [statistic] = useLatencyMode()

  const now = JSON.stringify(
    snapshot && pageAlarms(panels, { store, snapshot, chosen, source, statistic }),
  )
  // The same list while it says the same: a new one has the header measure it.
  const alarms = useMemo(() => JSON.parse(now) as Alarm[] | null, [now])

  // Before the first values nothing is known to be within its limits.
  return alarms && <AlarmList alarms={alarms} onJump={onJump} />
}
