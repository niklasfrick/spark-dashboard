import { useState, type ReactNode } from 'react'
import { ColorsContext, usePageColors } from '@/hooks/useColors'
import { ConnectionLostContext } from '@/hooks/useConnectionLost'
import { useMetrics } from '@/hooks/useMetrics'
import { useMetricsStore } from '@/hooks/useMetricsStore'
import { useSite } from '@/hooks/useSite'
import type { DashboardDocument, DashboardPage } from '@/lib/dashboard/schema'
import { cn } from '@/lib/utils'
import { AppHeader } from './AppHeader'
import { ConnectionBadge } from './ConnectionBadge'
import { PageMessage } from './PageMessage'
import { StatusDot, type LimitsSummary } from './StatusDot'

/** What the page below the header puts into it, and tells it. */
export interface HeaderSlots {
  /** Where its controls go, once that is there. */
  controls: HTMLElement | null
  /** Where its alarms go, while the connection stands. */
  alarmSlot: HTMLElement | null
  /** What stands in place of the alarms once the connection is lost. */
  connection: ReactNode
  /** Told what the alarms come to: see `PageAlarms`. */
  onLimitsChange: (limits: LimitsSummary | null) => void
}

interface DashboardFrameProps {
  /** Null until it has loaded. */
  document: DashboardDocument | null
  /** The page the address names, or null at the root. */
  pageId: string | null
  page: DashboardPage | undefined
  /** The page list. Given a way to close the menu when it is in one. */
  pages: (closeMenu?: () => void) => ReactNode
  /** The header is the edit bar of the page in view. */
  editing?: boolean
  /** A dialog has the lower half of a phone, and the menu gives way to it. */
  covered?: boolean
  /** Which dashboard this is: see `AppHeader`. */
  banner?: ReactNode
  /** Said between the header and the page. */
  notices?: ReactNode
  children: (header: HeaderSlots) => ReactNode
}

/**
 * What every dashboard has around its page: the connection, the colors and the
 * header.
 *
 * Snapshots are ingested here and nowhere else. Each panel subscribes to its own
 * series through the store, so this does not re-render per snapshot however many
 * panels the page holds.
 */
export function DashboardFrame({
  document,
  pageId,
  page,
  pages,
  editing = false,
  covered = false,
  banner,
  notices,
  children,
}: DashboardFrameProps) {
  const { connectionStatus, isStale } = useMetrics(useMetricsStore())
  const pageColors = usePageColors(document)
  // The page draws its controls into the header itself, so they stay part of
  // the edit session that lives in it.
  const [controls, setControls] = useState<HTMLDivElement | null>(null)
  const [alarmSlot, setAlarmSlot] = useState<HTMLDivElement | null>(null)
  const [limits, setLimits] = useState<LimitsSummary | null>(null)

  const lost = connectionStatus !== 'connected' || isStale
  const connection = <ConnectionBadge status={connectionStatus} isStale={isStale} />

  return (
    <ColorsContext.Provider value={pageColors}>
      {/* On a phone this is what scrolls, under a header that stays. */}
      <div
        className={cn(
          'flex h-dvh flex-col overflow-hidden phone:scroll-pt-28 phone:overflow-x-hidden phone:overflow-y-auto',
          // What is scrolled to stops under the edit bar, and under the banner.
          banner && 'phone:scroll-pt-40',
          // The last panels scroll clear of the dialog in the lower half.
          covered && 'phone:pb-[calc(max(55dvh,320px)+16px)]',
        )}
      >
        <AppHeader
          pageName={page?.name}
          status={page && !lost ? <div ref={setAlarmSlot} className="contents" /> : connection}
          statusDot={<StatusDot status={connectionStatus} isStale={isStale} limits={limits} />}
          editing={editing}
          controlsRef={setControls}
          menuGivesWay={covered}
          pages={pages}
          banner={banner}
        />

        {notices}

        {/* Three pixels short of the page margin: the grid keeps that much round
            every panel. */}
        <main className="min-h-0 flex-1 px-[5px] pb-[5px] phone:flex-[1_0_auto]">
          <ConnectionLostContext.Provider value={lost}>
            {children({ controls, alarmSlot, connection, onLimitsChange: setLimits })}
          </ConnectionLostContext.Provider>
          {document && !page && pageId !== null && <MissingPage pageId={pageId} />}
        </main>
      </div>
    </ColorsContext.Provider>
  )
}

/**
 * What a kiosk URL lands on once the page it names has been deleted. The way
 * out is the root, which falls back to the first page and so always has
 * something to show.
 */
function MissingPage({ pageId }: { pageId: string }) {
  const { basePath } = useSite()
  return (
    <PageMessage title="No page at this address">
      <p className="text-ink-2">
        This dashboard has no page “{pageId}”. It may have been deleted.
      </p>
      <p>
        <a href={`${basePath}/`} className="underline underline-offset-2">
          Back to the dashboard
        </a>
      </p>
    </PageMessage>
  )
}
