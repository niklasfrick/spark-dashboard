/**
 * Every panel the dashboard can put on a page, and what each one binds to.
 *
 * The granularity is deliberate: one panel per metric rather than a handful of
 * fixed composite cards, so an operator watching a training run can give GPU
 * temperature and power the whole screen and drop the network and disk panels
 * entirely. It is the reason the configuration is a versioned schema with a
 * migration obligation — a closed panel set with opaque geometry was considered
 * and rejected.
 *
 * **The ids are persisted.** They appear verbatim in saved documents, so
 * renaming one is a breaking change that needs a migration, not a refactor.
 * Adding one is additive and needs none.
 */

import type { MetricGroup } from '@/types/metrics'
import type { PanelSize } from './grid'

/** What a panel needs pointed at it before it can show anything. */
export type PanelBindingKind =
  /** One GPU, identified by its integer index. */
  | 'gpu'
  /** One inference engine, identified by its endpoint. */
  | 'engine'
  /** Nothing — the panel covers the whole host, or every engine at once. */
  | 'none'

/**
 * Where a panel type is listed in the palette: the GPU it reads, the host as a
 * whole, or an inference engine. The same three things a panel can be about,
 * which is why the headings need no further explaining.
 */
export type PanelGroup = 'gpu' | 'host' | 'engine'

/** The palette's groups, in the order they are listed. */
export const PANEL_GROUPS: readonly { id: PanelGroup; label: string }[] = [
  { id: 'gpu', label: 'GPU' },
  { id: 'host', label: 'Host' },
  { id: 'engine', label: 'Engine' },
]

/** What the dashboard knows about a panel type before any document is read. */
export interface PanelTypeSpec {
  /** The palette heading the type is listed under. */
  group: PanelGroup
  /** What has to be bound for the panel to render data. */
  binds: PanelBindingKind
  /** Title shown when the operator has not renamed the panel. */
  title: string
  /**
   * Size the palette places the panel at, when the standard one is wrong for
   * it. Only a starting point — the operator drags and resizes from there — so
   * a type only declares this when the standard size would land it unreadable.
   */
  size?: PanelSize
  /**
   * Whether the panel's rendering covers the time window it carries. Absent
   * means it does, which is true of every panel that charts a series; a type
   * declares `false` when its window would be a control that changes nothing.
   */
  windowed?: boolean
  /**
   * The type draws itself: a list, a log, an identity rather than numbers. Every
   * other type is drawn from its entry in `descriptions.ts`.
   */
  bespoke?: true
  /**
   * The metric groups the panel shows (ADR-0004). Bound to an engine that
   * reports none of them, the panel keeps its slot and says so; reporting only
   * some, it omits the parts that are missing. Absent on a panel that shows no
   * engine metrics — the engine's identity, its logs, its request timeline.
   */
  metricGroups?: readonly MetricGroup[]
  /** It asks the server for something of one engine, by the engine's endpoint. */
  needsEndpoint?: true
}

/**
 * What a panel is added at: a quarter of the grid's width and a bit under half
 * its height, so four sit in a row and the page still tiles.
 */
export const DEFAULT_PANEL_SIZE: PanelSize = { w: 3, h: 3 }

/**
 * The vocabulary. Declaration order is palette order, so related panels sit
 * together where an operator goes looking for them.
 */
export const PANEL_TYPES = {
  // ── Per-GPU hardware ────────────────────────────────────────────────────
  'gpu-utilization': { group: 'gpu', binds: 'gpu', title: 'GPU utilization' },
  'gpu-temperature': { group: 'gpu', binds: 'gpu', title: 'GPU temperature' },
  'gpu-power': { group: 'gpu', binds: 'gpu', title: 'GPU power' },
  'gpu-clock': { group: 'gpu', binds: 'gpu', title: 'GPU clock' },
  'gpu-memory': { group: 'gpu', binds: 'gpu', title: 'GPU memory' },
  'gpu-fan': { group: 'gpu', binds: 'gpu', title: 'GPU fan' },
  // Bus traffic per card: the disk/network I/O shape, bound to a GPU. Absent
  // on the unified-memory SoCs, where there is no link to report.
  'gpu-pcie': { group: 'gpu', binds: 'gpu', title: 'GPU PCIe' },
  // A discrete list rather than a series — but still windowed, unlike `logs`
  // below: the history store keeps a bounded ring of events and filters it by
  // the window, so choosing 15m over 5m genuinely shows the operator more.
  'gpu-events': { group: 'gpu', binds: 'gpu', title: 'GPU events', bespoke: true },

  // ── Host-wide hardware ──────────────────────────────────────────────────
  'cpu-utilization': { group: 'host', binds: 'none', title: 'CPU utilization' },
  'cpu-cores': { group: 'host', binds: 'none', title: 'CPU cores' },
  // Unified-memory hosts report one pool shared with the GPU, so this is a
  // host-wide panel rather than a per-GPU one.
  memory: { group: 'host', binds: 'none', title: 'Memory' },
  'disk-io': { group: 'host', binds: 'none', title: 'Disk I/O' },
  'network-io': { group: 'host', binds: 'none', title: 'Network' },

  // ── Engines ─────────────────────────────────────────────────────────────
  // The only engine panel that binds to nothing: it is about the host, not
  // about one target.
  'engines-overview': { group: 'engine', binds: 'none', title: 'All engines', bespoke: true },
  'engine-status': {
    group: 'engine',
    binds: 'engine',
    title: 'Engine',
    windowed: false,
    bespoke: true,
  },
  'engine-prefill-throughput': {
    group: 'engine',
    binds: 'engine',
    title: 'Prefill throughput',
    metricGroups: ['Throughput', 'TtftMean'],
  },
  'engine-decode-throughput': {
    group: 'engine',
    binds: 'engine',
    title: 'Decode throughput',
    metricGroups: ['Throughput', 'TpotMean'],
  },
  // `BatchSize` is deliberately left out: its tile is shown here, but tokens
  // per engine step is not a latency, so an engine reporting no latency group
  // gets the placeholder, batch size or not.
  'engine-latency': {
    group: 'engine',
    binds: 'engine',
    title: 'Latency',
    metricGroups: [
      'TtftMean',
      'TtftPercentiles',
      'TtftTail',
      'E2eMean',
      'E2ePercentiles',
      'ItlMean',
      'ItlPercentiles',
      'TpotMean',
      'TpotPercentiles',
      'QueueTime',
    ],
  },
  // Goodput is read off the latency histograms, which are what an engine
  // reporting percentiles has and one reporting only means does not. TTFT's
  // histogram is its tail group's, which an engine reporting only a p50 and a
  // p95 lacks.
  'engine-slo-goodput': {
    group: 'engine',
    binds: 'engine',
    title: 'SLO goodput',
    metricGroups: ['TtftTail', 'E2ePercentiles', 'ItlPercentiles', 'TpotPercentiles'],
  },
  'engine-requests': {
    group: 'engine',
    binds: 'engine',
    title: 'Requests',
    metricGroups: ['ActiveRequests', 'RequestTotal', 'Preemptions'],
  },
  'engine-cache': {
    group: 'engine',
    binds: 'engine',
    title: 'Cache',
    metricGroups: ['KvCache', 'PrefixCache'],
  },
  'engine-spec-decode': {
    group: 'engine',
    binds: 'engine',
    title: 'Speculative decoding',
    metricGroups: ['SpeculativeDecoding'],
  },
  // A mixture-of-experts model's experts: how many sit in the GPU cache, and
  // the GPU memory and host RAM they take.
  'engine-experts': {
    group: 'engine',
    binds: 'engine',
    title: 'Experts',
    metricGroups: ['ExpertPlacement'],
  },
  // How often those experts are used now, drawn as a map of them. A map has no
  // history, so it has no window to cover.
  'engine-expert-activity': {
    group: 'engine',
    binds: 'engine',
    title: 'Expert activity',
    windowed: false,
    bespoke: true,
    metricGroups: ['ExpertActivity'],
  },
  // Windowed for the same reason as `gpu-events`, and it needs the window
  // twice over: the requests are filtered by it, and the timeline draws each
  // one against it as the axis it is positioned on.
  'inference-timeline': {
    group: 'engine',
    binds: 'engine',
    title: 'Inference requests',
    bespoke: true,
  },
  // The log socket addresses an engine by endpoint, so logs bind like any
  // other engine panel instead of being a fixed drawer. A line of container
  // output is long, and a tail has no window to cover.
  logs: {
    group: 'engine',
    binds: 'engine',
    title: 'Logs',
    size: { w: 6, h: 4 },
    windowed: false,
    bespoke: true,
    needsEndpoint: true,
  },
} as const satisfies Record<string, PanelTypeSpec>

/** A panel type this build implements. */
export type PanelType = keyof typeof PANEL_TYPES

/** Every panel type, in palette order. */
export const PANEL_TYPE_IDS = Object.keys(PANEL_TYPES) as PanelType[]

/**
 * The palette's content: each group with the types declared under it, in
 * declaration order. Derived from the registry, so a type is listed under the
 * heading it names and nowhere else.
 */
export function panelTypesByGroup(): { id: PanelGroup; label: string; types: PanelType[] }[] {
  return PANEL_GROUPS.map(({ id, label }) => ({
    id,
    label,
    types: PANEL_TYPE_IDS.filter((type) => PANEL_TYPES[type].group === id),
  }))
}

/**
 * Whether this build implements the panel type.
 *
 * A saved document can name a type this build has never heard of — a newer
 * version added one, and the dashboard was rolled back. That panel keeps its
 * slot and renders as an unsupported-panel placeholder, because dropping it
 * would silently reflow an arrangement the operator authored.
 */
export function isKnownPanelType(type: string): type is PanelType {
  return Object.hasOwn(PANEL_TYPES, type)
}

/**
 * What the panel binds to. An unimplemented type binds to nothing: there is no
 * data to point at something that cannot be rendered.
 */
export function panelBindingKind(type: string): PanelBindingKind {
  return isKnownPanelType(type) ? PANEL_TYPES[type].binds : 'none'
}

/**
 * The title to show when the operator has not renamed the panel. An
 * unimplemented type falls back to its raw id so the placeholder can name what
 * it could not render.
 */
export function defaultPanelTitle(type: string): string {
  return isKnownPanelType(type) ? PANEL_TYPES[type].title : type
}

/**
 * The cells a newly placed panel takes. Click-to-add puts the panel in the
 * first free slot of this size and the operator moves it from there, so this
 * only has to be a sane starting point rather than the right answer.
 */
export function defaultPanelSize(type: string): PanelSize {
  return (isKnownPanelType(type) ? panelSpec(type).size : undefined) ?? DEFAULT_PANEL_SIZE
}

/**
 * Whether the panel type's rendering covers the time window it carries.
 *
 * An unimplemented type answers false: it renders a placeholder, so nothing it
 * carries reaches a chart. Its stored window is left untouched all the same,
 * because the build that understands the type will want it.
 */
export function isWindowedType(type: string): boolean {
  return isKnownPanelType(type) && panelSpec(type).windowed !== false
}

/** Whether the panel type has nothing to show where the feed keeps the engines'
 *  endpoints to itself, as the public one does. */
export function needsEndpoint(type: PanelType): boolean {
  return panelSpec(type).needsEndpoint === true
}

const NO_METRIC_GROUPS: readonly MetricGroup[] = []

/**
 * The metric groups a panel type shows — empty for a type that shows no engine
 * metrics, and for one this build does not implement. The same array on every
 * call, so a caller can depend on it.
 */
export function panelMetricGroups(type: string): readonly MetricGroup[] {
  return (isKnownPanelType(type) ? panelSpec(type).metricGroups : undefined) ?? NO_METRIC_GROUPS
}

/**
 * One type's declaration, read as the interface rather than as its own literal
 * type — which is what makes the optional fields readable on the types that
 * leave them out.
 */
function panelSpec(type: PanelType): PanelTypeSpec {
  return PANEL_TYPES[type]
}
