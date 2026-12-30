import { useColors } from '@/hooks/useColors'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import type { ElementSize } from '@/hooks/useElementSize'
import { useEngineNames } from '@/hooks/useEngineNames'
import { usePaint } from '@/hooks/usePaint'
import { useSite } from '@/hooks/useSite'
import { paintStyle } from '@/lib/color/resolve'
import { chosenColor } from '@/lib/dashboard/colors'
import { formatAge, formatReading } from '@/lib/format'
import {
  newestFirst,
  requestSummary,
  timelineAxis,
  timelineSpan,
  type TimelineAxis,
} from '@/lib/inferenceTimeline'
import { TIME_WINDOW_SECONDS } from '@/types/events'
import { usePanelHeader, usePanelSize } from '../panelFrame'
import { engineSource } from './engineLabel'
import { NARROW_PX, isShort, panelDensity } from './mode'
import { NotReported } from '../forms/Value'
import { PanelFacts } from './PanelFacts'
import { EnginePanelNotice, PanelNotice } from './PanelNotice'
import { PanelTable, type Column } from './PanelTable'
import { useEngineRequests } from './useEnginePanel'
import type { InferenceRequestData } from '@/types/metrics'
import type { PanelContentProps } from '../panelRegistry'

/**
 * The individual requests one engine finished inside the panel's window, each
 * drawn where it happened.
 *
 * Every other engine panel shows an aggregate — tokens per second averaged over
 * a poll, a latency percentile over a histogram. This one is the only place the
 * requests themselves are visible, which is what answers the questions an
 * aggregate cannot: whether the engine is serving one request at a time or
 * twelve at once, and whether the slow p99 is one cold start or a steady tail.
 *
 * The bars are positioned against the panel's window, so the axis is the same
 * one the charts beside it use and two panels can be read together.
 *
 * **No shipped backend fills `recent_requests` yet.** `EngineSnapshot` carries
 * the field and the wire format is settled, but both construction sites in
 * `src/engines/mod.rs` pass an empty vector — per-request metrics wait on the
 * engine adapters. Until one lands, this panel is correct and empty on a real
 * host, which is why the empty state says that none was reported, and not that
 * the engine had none.
 */
export function InferenceTimelinePanel({ panel }: PanelContentProps) {
  const { target, requests } = useEngineRequests(panel)
  const { reader } = useSite()
  const names = useEngineNames()
  const snapshot = useLatestSnapshot()
  const size = usePanelSize()
  const small = panelDensity(size) === 'small'
  const { colors } = useColors()
  // A bar is a request being answered, and has the color of those.
  const painted = usePaint()(chosenColor(colors, { type: 'engine-requests' }, 'active'))
  // The aggregate renders here too: requests compose by interleaving, so the
  // combined timeline is every engine's requests on one axis, and the header
  // says so, exactly as it does on the metric panels.
  const shown = target.status === 'resolved' || target.status === 'aggregate' ? target : null
  usePanelHeader(shown && engineSource(shown, names, reader))
  if (target.status !== 'resolved' && target.status !== 'aggregate') {
    return <EnginePanelNotice resolution={target} />
  }

  const { count, medianTps, medianTtftMs } = requestSummary(requests)
  if (count === 0) {
    return (
      <PanelNotice state="No requests listed">
        No request was reported on its own in the last {TIME_WINDOW_SECONDS[panel.window] / 60}{' '}
        minutes.
      </PanelNotice>
    )
  }

  // The newest sample anchors the axis, not wall clock: the bars then hold
  // still between snapshots rather than creeping leftward every frame.
  const axis = timelineAxis(snapshot?.timestamp_ms ?? 0, panel.window)
  const columns: Column<InferenceRequestData>[] = [
    { head: 'When', cell: (request) => <Bar request={request} axis={axis} />, fill: true },
    {
      head: 'tok/s',
      cell: (request) => formatReading(request.tokens_per_sec, 'tokens-per-sec').value,
      numeric: true,
      longest: '999,999',
    },
    {
      head: 'First token',
      cell: (request) => inMs(request.ttft_ms),
      numeric: true,
      longest: LONGEST_MS,
      from: 320,
    },
    {
      head: 'Took',
      cell: (request) => inMs(Math.max(0, request.end_ms - request.start_ms)),
      numeric: true,
      longest: LONGEST_MS,
      from: 420,
    },
    {
      head: 'Ago',
      cell: (request) => formatAge(request.end_ms, axis.to),
      numeric: true,
      longest: '59m',
      from: 500,
    },
  ]

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5" style={paintStyle(painted)}>
      {/* Medians, because one cold start drags a mean far enough to misreport
          the engine, and the bars below already show it. */}
      {!small && (
        <PanelFacts
          facts={[
            { name: 'Requests', value: <b>{count}</b> },
            { name: 'Median tok/s', value: <Median value={medianTps} unit="tokens-per-sec" /> },
            { name: 'Median first token', value: <Median value={medianTtftMs} unit="ms" /> },
          ].slice(0, factsShown(size))}
        />
      )}
      <div className="min-h-0 flex-1">
        <PanelTable
          label="Inference requests"
          columns={columns}
          rows={newestFirst(requests)}
          rowKey={(request, index) => `${request.start_ms}-${request.end_ms}-${index}`}
        />
      </div>
    </div>
  )
}

/** One line of them in a short panel, or no request would have room below. */
function factsShown({ width, height }: ElementSize): number {
  if (!isShort(height) || width >= 300) return 3
  return width < NARROW_PX ? 1 : 2
}

function Median({ value, unit }: { value: number | null; unit: 'tokens-per-sec' | 'ms' }) {
  if (value === null) return <NotReported />
  if (unit === 'ms') return <b>{inMs(value)}</b>
  return <b>{formatReading(value, unit).value}</b>
}

const LONGEST_MS = '59.99 min'

/** "350 ms", or "2.40 s". */
function inMs(value: number): string {
  const reading = formatReading(value, 'ms')
  return `${reading.value} ${reading.unit}`
}

/** One request where it happened in the window. */
function Bar({ request, axis }: { request: InferenceRequestData; axis: TimelineAxis }) {
  const { leftPercent, widthPercent } = timelineSpan(request, axis)
  return (
    <span className="relative block h-2 bg-plot">
      <span
        className="absolute inset-y-0 min-w-0.5 bg-(--c)"
        style={{ left: `${leftPercent}%`, width: `${widthPercent}%` }}
      />
    </span>
  )
}
