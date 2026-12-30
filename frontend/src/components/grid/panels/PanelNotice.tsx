import type { ReactNode } from 'react'
import { useEngineNames } from '@/hooks/useEngineNames'
import { useSite } from '@/hooks/useSite'
import {
  metricsRefusedMessage,
  metricsOffMessage,
  notReportedByAnyMessage,
  notReportedMessage,
} from '@/lib/format'
import { usePanelSize } from '../panelFrame'
import { FRAME, panelDensity } from './mode'
import type { EnginePanelNoticeState } from './useEnginePanel'
import type { GpuPanelResolution } from './useGpuPanel'

/**
 * What a panel says where its data would be: the state's name, then the reason
 * and the remedy. A small panel has room for the name alone, and a screen
 * reader gets the rest.
 */
export function PanelNotice({
  state,
  advice,
  children,
}: {
  state: string
  /** What the operator can do about it, after the reason. A visitor never sees it. */
  advice?: string
  children?: ReactNode
}) {
  const { reader } = useSite()
  const density = panelDensity(usePanelSize())
  return (
    <div className="flex h-full min-h-0 flex-col gap-1 overflow-y-auto pt-1">
      <b
        className="leading-tight"
        style={{ fontSize: Math.max(15, FRAME[density].figure / 2) }}
      >
        {state}
      </b>
      {children && (
        <p
          className={
            density === 'small'
              ? 'sr-only'
              : 'max-w-[44ch] text-[13px] leading-[18px] wrap-anywhere text-ink-2'
          }
        >
          {children}
          {advice && reader === 'operator' && ` ${advice}`}
        </p>
      )}
    </div>
  )
}

const ANOTHER_SOURCE = 'Pick another source in the panel settings.'

/** Nothing on this host serves a model. */
export function NoEngineNotice() {
  return (
    <PanelNotice state="No engine">
      No inference engine is running on this host. This panel fills when one starts.
    </PanelNotice>
  )
}

/** Before the first snapshot. */
export function WaitingNotice() {
  return <PanelNotice state="Waiting for metrics" />
}

/**
 * What an engine panel says instead of data. Silent substitution is prohibited
 * (see `lib/dashboard/bindings.ts`), so each way of having no target names
 * itself — an operator who changed an engine's port sees which panels now point
 * at nothing, and a panel never fills the gap with another engine's numbers.
 */
export function EnginePanelNotice({ resolution }: { resolution: EnginePanelNoticeState }) {
  const { reader, namesEndpoints } = useSite()
  const { name } = useEngineNames()
  switch (resolution.status) {
    case 'waiting':
      return <WaitingNotice />
    // Not a moment that passes, unlike every other notice here: the engine
    // never reports this, and saying "not yet" — or showing a zero — would
    // promise data that is not coming.
    case 'not-reported':
      return (
        <PanelNotice state="Not reported">
          {notReportedMessage(name(resolution.engine), resolution.groups)}
        </PanelNotice>
      )
    // The same, for all models: no running engine reports the panel's groups,
    // so a combined zero would be a figure nobody measured.
    case 'not-reported-by-any':
      return (
        <PanelNotice state="Not reported">{notReportedByAnyMessage(resolution.groups)}</PanelNotice>
      )
    // The engine serves and could report these metrics — it was launched
    // without the flag that publishes them. "Does not report" would blame
    // the engine; this names the fix (ADR-0004's distinct wire state).
    case 'metrics-off':
      return (
        <PanelNotice state="Metrics off">
          {metricsOffMessage(name(resolution.engine), resolution.flag, reader)}
        </PanelNotice>
      )
    // The metrics are on, and the engine refused the dashboard its key — the
    // fix the Engine panel names for a refused model name, said of the metrics.
    case 'metrics-refused':
      return (
        <PanelNotice state={reader === 'operator' ? 'Key needed' : 'Not available'}>
          {metricsRefusedMessage(name(resolution.engine), reader)}
        </PanelNotice>
      )
    case 'starting':
      return (
        <PanelNotice state="Warming up">
          {name(resolution.engine)} has no metrics yet.
        </PanelNotice>
      )
    case 'offline':
      return (
        <PanelNotice state="Engine offline">
          {name(resolution.engine)} {resolution.detail}
        </PanelNotice>
      )
    case 'missing':
      return (
        <PanelNotice state="Engine not found" advice={ANOTHER_SOURCE}>
          {namesEndpoints
            ? `No engine at ${resolution.requested}.`
            : 'This panel’s engine is not on this host.'}
        </PanelNotice>
      )
    case 'unselected':
      return <NoEngineNotice />
    case 'unreadable':
      return (
        <PanelNotice state="Engine not found" advice={ANOTHER_SOURCE}>
          This panel’s pinned engine could not be read.
        </PanelNotice>
      )
  }
}

/**
 * What a GPU panel says instead of data, on the same terms as the engine
 * notices above.
 */
export function GpuPanelNotice({
  resolution,
}: {
  resolution: Exclude<GpuPanelResolution, { status: 'resolved' }>
}) {
  switch (resolution.status) {
    case 'waiting':
      return <WaitingNotice />
    case 'missing':
      return (
        <PanelNotice state="GPU not found" advice={ANOTHER_SOURCE}>
          {resolution.requested} is not on this host.
        </PanelNotice>
      )
    case 'unselected':
      return <PanelNotice state="No GPU">There is no GPU on this host.</PanelNotice>
    case 'unreadable':
      return (
        <PanelNotice state="GPU not found" advice={ANOTHER_SOURCE}>
          This panel’s pinned GPU could not be read.
        </PanelNotice>
      )
  }
}
