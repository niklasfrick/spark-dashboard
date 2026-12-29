/**
 * Which React component renders each panel type's content.
 *
 * The registry is keyed by the persisted panel-type vocabulary in
 * `lib/dashboard/panels`, and is deliberately allowed to lag it: a type the
 * vocabulary knows but no component implements yet renders as a placeholder
 * that keeps its grid slot. That is what lets the panel tickets land one at a
 * time against a preset that already names every type.
 *
 * Nothing is lagging today — every type in the vocabulary has a component, and
 * `panelRegistry.test` holds it that way. The lag is kept as an affordance for
 * the next type to be named, not as a description of this build.
 */

import type { ComponentType, ReactElement } from 'react'
import { isKnownPanelType, type PanelType } from '@/lib/dashboard/panels'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { DescribedPanel } from './panels/DescribedPanel'
import { EngineStatusPanel } from './panels/EngineStatusPanel'
import { EnginesOverviewPanel } from './panels/EnginesOverviewPanel'
import { ExpertActivityPanel } from './panels/ExpertActivityPanel'
import { GpuEventsPanel } from './panels/GpuEventsPanel'
import { InferenceTimelinePanel } from './panels/InferenceTimelinePanel'
import { LogsPanel } from './panels/LogsPanel'

/** Every panel content component takes the panel it renders, nothing else —
 *  data comes from the metrics store, not from props threaded through the grid. */
export interface PanelContentProps {
  panel: DashboardPanel
}

const panelContent: Partial<Record<PanelType, ComponentType<PanelContentProps>>> = {
  'gpu-utilization': DescribedPanel,
  'gpu-temperature': DescribedPanel,
  'gpu-power': DescribedPanel,
  'gpu-clock': DescribedPanel,
  'gpu-memory': DescribedPanel,
  'gpu-fan': DescribedPanel,
  'gpu-pcie': DescribedPanel,
  'gpu-events': GpuEventsPanel,
  'cpu-utilization': DescribedPanel,
  'cpu-cores': DescribedPanel,
  memory: DescribedPanel,
  'disk-io': DescribedPanel,
  'network-io': DescribedPanel,
  'engine-prefill-throughput': DescribedPanel,
  'engine-decode-throughput': DescribedPanel,
  'engine-latency': DescribedPanel,
  'engine-requests': DescribedPanel,
  'engine-slo-goodput': DescribedPanel,
  'engine-cache': DescribedPanel,
  'engine-spec-decode': DescribedPanel,
  'engine-experts': DescribedPanel,
  'engine-expert-activity': ExpertActivityPanel,
  'engine-status': EngineStatusPanel,
  'engines-overview': EnginesOverviewPanel,
  'inference-timeline': InferenceTimelinePanel,
  logs: LogsPanel,
}

/**
 * The panel types this build renders. Exported for the spec that holds the
 * registry against the vocabulary: a type the palette offers and no component
 * renders is a gap an operator only finds by adding an empty box (#110).
 */
export function implementedPanelTypes(): PanelType[] {
  return Object.keys(panelContent) as PanelType[]
}

/**
 * The panel's content element, or null when this build cannot render the type.
 * Returns an element rather than the component so no caller holds a component
 * looked up during its own render — the registered components stay the only
 * component identities involved.
 */
export function renderPanelContent(panel: DashboardPanel): ReactElement | null {
  const Content = isKnownPanelType(panel.type) ? panelContent[panel.type] : undefined
  return Content ? <Content panel={panel} /> : null
}
