import { useGpuEvents, useLatestSnapshot } from '@/hooks/useMetricsStore'
import { formatAge } from '@/lib/format'
import { gpuIndexOf } from '@/lib/identity'
import { usePanelHeader, usePanelSize } from '../panelFrame'
import { NARROW_PX, panelDensity } from './mode'
import { GpuPanelNotice, PanelNotice } from './PanelNotice'
import { PanelTable, type Column } from './PanelTable'
import { useGpuPanel } from './useGpuPanel'
import { TIME_WINDOW_SECONDS } from '@/types/events'
import type { GpuEventData } from '@/types/metrics'
import type { PanelContentProps } from '../panelRegistry'

/**
 * What one GPU has complained about inside the panel's window: thermal
 * slowdowns, hardware throttling, power brakes.
 *
 * A list rather than a chart, because an event has no value to plot — it either
 * happened or it did not, and the thing an operator needs is which one and how
 * long ago. It reads beside the temperature and power panels: those say the GPU
 * is at 88°C, this says the driver has started clipping its clocks over it.
 */
export function GpuEventsPanel({ panel }: PanelContentProps) {
  const resolution = useGpuPanel(panel)
  const events = useGpuEvents(panel.window)
  const snapshot = useLatestSnapshot()
  const size = usePanelSize()
  const small = panelDensity(size) === 'small'
  const narrow = size.width < NARROW_PX
  // Above the early return, like every hook here — a panel whose binding has
  // not resolved still has to call it, with nothing to report.
  usePanelHeader(resolution.status === 'resolved' ? { source: resolution.gpu.name } : null)

  if (resolution.status !== 'resolved') return <GpuPanelNotice resolution={resolution} />

  const index = gpuIndexOf(resolution.gpu)
  // `gpu_index` is nullable on the wire, and null means the primary GPU — the
  // same normalization `gpuIndexOf` applies to the GPU itself, so an event the
  // collector could not attribute lands on the panel showing GPU 0 rather than
  // on none of them.
  const mine = events.filter((event) => (event.gpu_index ?? 0) === index)
  // The newest sample, not wall clock: the ages then hold still between
  // snapshots instead of ticking under a dashboard nobody is touching.
  const now = snapshot?.timestamp_ms ?? 0

  if (mine.length === 0) {
    return <PanelNotice state="No events">Nothing reported in the last {TIME_WINDOW_SECONDS[panel.window] / 60} minutes.</PanelNotice>
  }

  // Sorted rather than reversed: a poll that detected three throttle reasons at
  // once stamps them all with the same time, and a stable sort leaves those in
  // the order the collector found them instead of inverting it.
  const newestFirst = [...mine].sort((a, b) => b.timestamp_ms - a.timestamp_ms)

  const age = (event: GpuEventData) => formatAge(event.timestamp_ms, now)
  const ago: Column<GpuEventData> = { head: 'Ago', cell: age, numeric: true, longest: '59m' }
  const columns: Column<GpuEventData>[] =
    size.width === 0 || size.width >= DETAIL_FROM_PX
      ? [
          { head: 'Event', cell: (event) => <b>{eventName(event)}</b>, longest: LONGEST_EVENT },
          { head: 'Detail', cell: ({ detail }) => detail, fill: true },
          ago,
        ]
      : [
          {
            head: 'Event',
            fill: true,
            cell: (event) => (
              <div className={small ? undefined : 'py-1.5'}>
                <b className="whitespace-normal">{eventName(event)}</b>
                {!small && (
                  <p className="text-xs whitespace-normal text-ink-2">{event.detail}</p>
                )}
                {narrow && <p className="text-xs">{age(event)}</p>}
              </div>
            ),
          },
          ...(narrow ? [] : [ago]),
        ]
  return (
    <PanelTable
      label="GPU events"
      columns={columns}
      rows={newestFirst}
      rowKey={(event, index) => `${event.timestamp_ms}-${event.event_type}-${index}`}
      rowTitle={(event) => event.detail}
    />
  )
}

/** From this panel width the longest detail there is has room beside its event.
 *  Under it, it goes below. */
const DETAIL_FROM_PX = 420

/** Of the backend's three: thermal, throttle and power brake. */
const LONGEST_EVENT = 'Power brake'

/** "power_brake" as "Power brake". */
function eventName({ event_type }: GpuEventData): string {
  const words = event_type.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
