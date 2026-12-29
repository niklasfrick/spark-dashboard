import { describe, it, expect } from 'vitest'
import { GRID_COLUMNS, GRID_MAX_ROWS } from './grid'
import {
  PANEL_GROUPS,
  PANEL_TYPES,
  PANEL_TYPE_IDS,
  defaultPanelSize,
  defaultPanelTitle,
  isKnownPanelType,
  isWindowedType,
  panelBindingKind,
  panelMetricGroups,
  panelTypesByGroup,
} from './panels'

describe('the panel type vocabulary', () => {
  it('is the exact set of ids that may appear in a saved document', () => {
    // These strings are persisted, so renaming one breaks every saved
    // dashboard that used it. This spec exists to make that a deliberate
    // decision with a migration rather than a silent rename.
    expect(PANEL_TYPE_IDS).toEqual([
      'gpu-utilization',
      'gpu-temperature',
      'gpu-power',
      'gpu-clock',
      'gpu-memory',
      'gpu-fan',
      'gpu-pcie',
      'gpu-events',
      'cpu-utilization',
      'cpu-cores',
      'memory',
      'disk-io',
      'network-io',
      'engines-overview',
      'engine-status',
      'engine-prefill-throughput',
      'engine-decode-throughput',
      'engine-latency',
      'engine-slo-goodput',
      'engine-requests',
      'engine-cache',
      'engine-spec-decode',
      'engine-experts',
      'engine-expert-activity',
      'inference-timeline',
      'logs',
    ])
  })

  it('gives every panel type a non-empty default title', () => {
    for (const id of PANEL_TYPE_IDS) {
      expect(PANEL_TYPES[id].title, id).toBeTruthy()
    }
  })
})

describe('isKnownPanelType', () => {
  it('accepts every declared type', () => {
    for (const id of PANEL_TYPE_IDS) {
      expect(isKnownPanelType(id), id).toBe(true)
    }
  })

  it('rejects a type this build does not implement', () => {
    expect(isKnownPanelType('gpu-voltage')).toBe(false)
  })

  it('rejects a type that only looks like an object key', () => {
    expect(isKnownPanelType('constructor')).toBe(false)
    expect(isKnownPanelType('toString')).toBe(false)
  })
})

describe('panelBindingKind', () => {
  it('reports the per-GPU panels as binding to a GPU', () => {
    expect(panelBindingKind('gpu-utilization')).toBe('gpu')
    expect(panelBindingKind('gpu-events')).toBe('gpu')
  })

  it('reports the per-engine panels as binding to an engine', () => {
    expect(panelBindingKind('engine-latency')).toBe('engine')
    // The log socket addresses an engine by endpoint, so a log panel is bound
    // like any other engine panel rather than being a special case.
    expect(panelBindingKind('logs')).toBe('engine')
  })

  it('reports host-wide panels as binding to nothing', () => {
    expect(panelBindingKind('memory')).toBe('none')
    expect(panelBindingKind('disk-io')).toBe('none')
    // The overview covers every engine at once, so there is nothing to pin.
    expect(panelBindingKind('engines-overview')).toBe('none')
  })

  it('reports an unimplemented type as binding to nothing', () => {
    // Nothing can be bound for a panel this build cannot render at all; it
    // shows an unsupported-panel placeholder instead.
    expect(panelBindingKind('gpu-voltage')).toBe('none')
  })
})

describe('defaultPanelSize', () => {
  it('gives every panel type a size that fits an empty page', () => {
    // A size no page could ever hold would make its palette entry permanently
    // refusable, which reads as a broken palette rather than as a full page.
    for (const id of PANEL_TYPE_IDS) {
      const { w, h } = defaultPanelSize(id)
      expect(w, id).toBeGreaterThanOrEqual(1)
      expect(h, id).toBeGreaterThanOrEqual(1)
      expect(w, id).toBeLessThanOrEqual(GRID_COLUMNS)
      expect(h, id).toBeLessThanOrEqual(GRID_MAX_ROWS)
    }
  })

  it('gives a log panel the extra width a line of output needs', () => {
    expect(defaultPanelSize('logs').w).toBeGreaterThan(defaultPanelSize('gpu-power').w)
  })

  it('falls back to the standard size for an unimplemented panel', () => {
    // A rolled-back build cannot add one of these from the palette, but the
    // size is still asked for wherever a panel is placed by type.
    expect(defaultPanelSize('gpu-voltage')).toEqual(defaultPanelSize('gpu-power'))
  })
})

describe('isWindowedType', () => {
  it('reports a charting panel as covering a time window', () => {
    expect(isWindowedType('gpu-power')).toBe(true)
    expect(isWindowedType('engine-latency')).toBe(true)
  })

  it('reports the log panel as not covering one', () => {
    // Logs are a live tail of whatever the engine last printed, so offering a
    // window to choose would be a control that changes nothing.
    expect(isWindowedType('logs')).toBe(false)
  })

  it('reports an engine’s identity as not covering one', () => {
    expect(isWindowedType('engine-status')).toBe(false)
  })

  it('is false for the map of the experts, which has no history', () => {
    expect(isWindowedType('engine-expert-activity')).toBe(false)
  })

  it('reports an unimplemented panel as not covering one', () => {
    expect(isWindowedType('gpu-voltage')).toBe(false)
  })
})

describe('defaultPanelTitle', () => {
  it('names a known panel in the operator-facing wording', () => {
    expect(defaultPanelTitle('gpu-utilization')).toBe('GPU utilization')
  })

  it('falls back to the raw type for an unimplemented panel', () => {
    // The placeholder can then say which panel type it could not render,
    // which is what tells an operator they rolled the dashboard back.
    expect(defaultPanelTitle('gpu-voltage')).toBe('gpu-voltage')
  })
})

describe('panelMetricGroups', () => {
  it('names the metric groups each engine metric panel shows', () => {
    const declared = Object.fromEntries(
      PANEL_TYPE_IDS.filter((id) => panelMetricGroups(id).length > 0).map((id) => [
        id,
        panelMetricGroups(id),
      ]),
    )
    expect(declared).toEqual({
      'engine-prefill-throughput': ['Throughput', 'TtftMean'],
      'engine-decode-throughput': ['Throughput', 'TpotMean'],
      'engine-latency': [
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
      'engine-slo-goodput': [
        'TtftTail',
        'E2ePercentiles',
        'ItlPercentiles',
        'TpotPercentiles',
      ],
      'engine-requests': ['ActiveRequests', 'RequestTotal', 'Preemptions'],
      'engine-cache': ['KvCache', 'PrefixCache'],
      'engine-spec-decode': ['SpeculativeDecoding'],
      'engine-experts': ['ExpertPlacement'],
      'engine-expert-activity': ['ExpertActivity'],
    })
  })

  it('gives none to a panel that shows no engine metrics', () => {
    // The engine's identity and its logs are there whatever it reports; the
    // overview spans every engine and is not bound to one.
    for (const id of ['engine-status', 'logs', 'inference-timeline', 'engines-overview', 'gpu-power']) {
      expect(panelMetricGroups(id), id).toEqual([])
    }
  })

  it('gives none to a panel type this build does not implement', () => {
    expect(panelMetricGroups('gpu-voltage')).toEqual([])
  })
})

describe('the palette groups', () => {
  it('lists GPU, Host and Engine, in that order', () => {
    expect(PANEL_GROUPS.map((g) => g.label)).toEqual(['GPU', 'Host', 'Engine'])
  })

  it('puts every panel type in exactly one group, the one it declares', () => {
    const grouped = panelTypesByGroup().flatMap((g) => g.types)
    expect([...grouped].sort()).toEqual([...PANEL_TYPE_IDS].sort())
    for (const { id, types } of panelTypesByGroup()) {
      for (const type of types) expect(PANEL_TYPES[type].group, type).toBe(id)
    }
  })

  it('keeps declaration order inside a group, so the palette order is stable', () => {
    for (const { types } of panelTypesByGroup()) {
      const positions = types.map((t) => PANEL_TYPE_IDS.indexOf(t))
      expect(positions).toEqual([...positions].sort((a, b) => a - b))
    }
  })

  it('groups a panel by what it reads', () => {
    for (const { id, types } of panelTypesByGroup()) {
      if (id === 'gpu') for (const t of types) expect(PANEL_TYPES[t].binds, t).toBe('gpu')
      if (id === 'engine') {
        for (const t of types) expect(['engine', 'none'], t).toContain(PANEL_TYPES[t].binds)
      }
    }
  })
})
