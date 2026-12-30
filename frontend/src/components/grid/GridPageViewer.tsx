import { useCallback, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { HeaderSlots } from '@/components/DashboardFrame'
import { PageAlarms } from '@/components/PageAlarms'
import { PageSelectionProvider } from '@/hooks/PageSelectionProvider'
import { useEngineRotation } from '@/hooks/useEngineRotation'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { EmptyPage } from './EmptyPageHint'
import { EngineRotationControl } from './EngineRotationControl'
import { GridPage } from './GridPage'
import { jumpToPanel } from './jumpToPanel'

interface GridPageViewerProps extends HeaderSlots {
  page: DashboardPage
  /** The controls beside the engine rotation. */
  tools: ReactNode
}

/** A page as it is stored. `GridPageEditor` is the one that can change it. */
export function GridPageViewer({
  page,
  tools,
  controls,
  alarmSlot,
  onLimitsChange,
}: GridPageViewerProps) {
  const gridRef = useRef<HTMLDivElement>(null)
  const jumpTo = useCallback((panelId: string) => jumpToPanel(gridRef.current, panelId), [])

  return (
    <PageSelectionProvider source={page.source}>
      <ViewerControls header={controls} tools={tools} />
      {alarmSlot &&
        createPortal(
          <PageAlarms panels={page.panels} onJump={jumpTo} onLimitsChange={onLimitsChange} />,
          alarmSlot,
        )}
      <div ref={gridRef} className="relative h-full">
        <GridPage page={page} />
        {page.panels.length === 0 && <EmptyPage />}
      </div>
    </PageSelectionProvider>
  )
}

/** On a phone they are there only while the menu is open, so the clock that
 *  rotates the engines runs here. */
function ViewerControls({ header, tools }: { header: Element | null; tools: ReactNode }) {
  const rotation = useEngineRotation()
  return (
    header &&
    createPortal(
      <>
        <EngineRotationControl rotation={rotation} />
        {tools}
      </>,
      header,
    )
  )
}
