import { useColors } from '@/hooks/useColors'
import type { ElementSize } from '@/hooks/useElementSize'
import { useEngineNames } from '@/hooks/useEngineNames'
import { usePaint } from '@/hooks/usePaint'
import { useSite } from '@/hooks/useSite'
import { chosenColor } from '@/lib/dashboard/colors'
import { expertFacts, expertSentence } from '@/lib/expertActivity'
import { cn } from '@/lib/utils'
import { usePanelHeader, usePanelSize } from '../panelFrame'
import { engineSource } from './engineLabel'
import { ExpertMap } from './ExpertMap'
import { bodyBox, isShort, panelDensity } from './mode'
import { PanelFacts } from './PanelFacts'
import { EnginePanelNotice, PanelNotice, WaitingNotice } from './PanelNotice'
import { useEnginePanel } from './useEnginePanel'
import type { PanelContentProps } from '../panelRegistry'

/** From this panel width on, a short panel has its facts beside the map. */
const BESIDE_FROM_PX = 360
/** And from this one on, a high panel has all of them in a line above it. */
const LINE_FROM_PX = 300
/** A fact's two lines of words, and the gap to the next one under it. */
const FACT_PX = 36
const FACT_GAP_PX = 8

/**
 * How busy each part of a mixture-of-experts model's experts is now. A cell of
 * the map heats up while its expert is in use and cools down after, so an idle
 * engine is an even, quiet honeycomb.
 *
 * It says how often the experts are used and not where they are kept, which is
 * the "Experts" panel's to say.
 */
export function ExpertActivityPanel({ panel }: PanelContentProps) {
  const target = useEnginePanel(panel)
  const { reader } = useSite()
  const names = useEngineNames()
  const size = usePanelSize()
  const { colors } = useColors()
  // The color the Experts panel has for the experts themselves.
  const { color } = usePaint()(chosenColor(colors, { type: 'engine-experts' }, 'on-gpu'))
  usePanelHeader(target.status === 'resolved' ? engineSource(target, names, reader) : null)

  // Two models' experts have nothing in common, so there is no map of them all.
  if (target.status === 'aggregate') {
    return (
      <PanelNotice state="All models" advice="Pick a source in the panel settings.">
        This page shows all models, and this panel shows the experts of one.
      </PanelNotice>
    )
  }
  if (target.status !== 'resolved') return <EnginePanelNotice resolution={target} />
  const activity = target.metric('expert_activity')
  if (!activity) return <WaitingNotice />

  const beside = isShort(size.height)
  const facts = expertFacts(activity).slice(0, factsShown(size))
  return (
    <div className={cn('flex h-full min-h-0 gap-3', !beside && 'flex-col')}>
      {facts.length > 0 && (
        <div className={cn('shrink-0', beside && 'w-28')}>
          <PanelFacts facts={facts.map(({ name, value }) => ({ name, value: <b>{value}</b> }))} />
        </div>
      )}
      <div className="min-h-0 min-w-0 flex-1">
        <ExpertMap activity={activity} color={color} label={expertSentence(activity)} />
      </div>
    </div>
  )
}

/** As many as leave the map its room. */
function factsShown(size: ElementSize): number {
  if (panelDensity(size) === 'small') return 0
  if (!isShort(size.height)) return size.width === 0 || size.width >= LINE_FROM_PX ? 3 : 2
  if (size.width < BESIDE_FROM_PX) return 0
  const { height } = bodyBox(size, 'none')
  return Math.floor((height + FACT_GAP_PX) / (FACT_PX + FACT_GAP_PX))
}
