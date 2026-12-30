import { describe, expect, it } from 'vitest'
import { PANEL_DESCRIPTIONS } from './descriptions'
import {
  FORM_LABEL,
  defaultSeries,
  formDraws,
  isTrendForm,
  offeredForms,
  panelUsesWindow,
  PANEL_FORMS,
  readForm,
  readSeriesSelection,
  selectableSeries,
  showsTokenTotal,
  type PanelForm,
} from './forms'
import { DASHBOARD_SCHEMA_VERSION } from './schema'
import { PANEL_TYPE_IDS } from './panels'

const TREND: PanelForm[] = ['figure', 'line', 'area', 'columns', 'table']
const PARTS: PanelForm[] = ['figure', 'line', 'area', 'columns', 'stacked', 'table']
const SCALE_AND_TREND: PanelForm[] = [
  'figure',
  'gauge',
  'level',
  'line',
  'area',
  'columns',
  'table',
]

/** What each panel type offers in its settings, written out: the rules derive
 *  it, and this is what an operator should find there. */
const OFFERED: Record<string, PanelForm[]> = {
  'gpu-utilization': SCALE_AND_TREND,
  'gpu-temperature': SCALE_AND_TREND,
  'gpu-power': SCALE_AND_TREND,
  'gpu-clock': TREND,
  'gpu-memory': SCALE_AND_TREND,
  'gpu-fan': SCALE_AND_TREND,
  'gpu-pcie': PARTS,
  'cpu-utilization': SCALE_AND_TREND,
  'cpu-cores': ['level', 'heatmap', 'cells', 'table'],
  memory: ['figure', 'gauge', 'level', 'line', 'area', 'columns', 'stacked', 'table'],
  'disk-io': PARTS,
  'network-io': PARTS,
  'engine-prefill-throughput': TREND,
  'engine-decode-throughput': TREND,
  'engine-latency': TREND,
  'engine-slo-goodput': ['figure', 'gauge', 'level', 'table'],
  'engine-requests': PARTS,
  'engine-cache': SCALE_AND_TREND,
  'engine-spec-decode': SCALE_AND_TREND,
  'engine-experts': SCALE_AND_TREND,
  'engine-expert-activity': [],
  'gpu-events': [],
  'engines-overview': [],
  'engine-status': [],
  'inference-timeline': [],
  logs: [],
}

describe('offeredForms', () => {
  it('offers each panel type the forms its data can fill', () => {
    const offered = Object.fromEntries(PANEL_TYPE_IDS.map((type) => [type, offeredForms(type)]))
    expect(offered).toEqual(OFFERED)
  })

  it('never offers a form that would draw none of the type’s series', () => {
    for (const [type, { series }] of Object.entries(PANEL_DESCRIPTIONS)) {
      // A family has no fixed series: its members fill every form it offers.
      if (series.length === 0) continue
      for (const form of offeredForms(type)) {
        expect(series.some(({ id }) => formDraws(form, type, id)), `${type} ${form}`).toBe(true)
      }
    }
  })

  it('offers nothing for a type this build does not implement', () => {
    expect(offeredForms('gpu-voltage')).toEqual([])
  })
})

describe('the form names', () => {
  it('are pinned, because saved documents hold them', () => {
    // Changing these is a new version with a migration, not an edit here.
    expect(DASHBOARD_SCHEMA_VERSION).toBe(6)
    expect(PANEL_FORMS).toEqual([
      'figure',
      'gauge',
      'level',
      'line',
      'area',
      'columns',
      'stacked',
      'heatmap',
      'cells',
      'table',
    ])
  })

  it('read as different things in the settings', () => {
    expect(new Set(PANEL_FORMS.map((form) => FORM_LABEL[form])).size).toBe(PANEL_FORMS.length)
  })

  it('tell the ones drawn against time from the ones that show now', () => {
    expect(PANEL_FORMS.filter(isTrendForm)).toEqual([
      'line',
      'area',
      'columns',
      'stacked',
      'heatmap',
    ])
  })
})

describe('readForm', () => {
  it('keeps a form the type offers', () => {
    expect(readForm('gauge', 'gpu-power')).toBe('gauge')
    expect(readForm('heatmap', 'cpu-cores')).toBe('heatmap')
  })

  it('reads anything else as automatic', () => {
    expect(readForm(undefined, 'gpu-power')).toBeUndefined()
    expect(readForm(3, 'gpu-power')).toBeUndefined()
    expect(readForm(['gauge'], 'gpu-power')).toBeUndefined()
    expect(readForm('pie', 'gpu-power')).toBeUndefined()
    // Known, and not one this type can fill.
    expect(readForm('gauge', 'gpu-clock')).toBeUndefined()
    expect(readForm('line', 'logs')).toBeUndefined()
  })

  it('keeps a known form on a type this build does not implement', () => {
    expect(readForm('gauge', 'gpu-voltage')).toBe('gauge')
    expect(readForm('pie', 'gpu-voltage')).toBeUndefined()
  })
})

describe('selectableSeries', () => {
  it('lists a type’s series by id and label, in its own order', () => {
    expect(selectableSeries('disk-io')).toEqual([
      { id: 'read', label: 'Read' },
      { id: 'write', label: 'Write' },
    ])
  })

  it('offers no choice where there is none to make', () => {
    // One series, a family that differs per host, a bespoke type, an unknown one.
    for (const type of ['gpu-power', 'cpu-cores', 'logs', 'gpu-voltage']) {
      expect(selectableSeries(type), type).toEqual([])
    }
  })
})

describe('readSeriesSelection', () => {
  it('puts the chosen series in the type’s order, once each', () => {
    expect(readSeriesSelection(['itl', 'ttft', 'itl'], 'engine-latency', undefined)).toEqual(['ttft', 'itl'])
  })

  it('drops ids the type does not have', () => {
    expect(readSeriesSelection(['ttft', 'latte', 7], 'engine-latency', undefined)).toEqual(['ttft'])
  })

  it('stores nothing for everything, nothing and nonsense', () => {
    expect(readSeriesSelection(['write', 'read'], 'disk-io', undefined)).toBeUndefined()
    expect(readSeriesSelection([], 'disk-io', undefined)).toBeUndefined()
    expect(readSeriesSelection(['latte'], 'disk-io', undefined)).toBeUndefined()
    expect(readSeriesSelection('read', 'disk-io', undefined)).toBeUndefined()
    expect(readSeriesSelection(undefined, 'disk-io', undefined)).toBeUndefined()
  })

  it('stores no selection for a type without a choice', () => {
    expect(readSeriesSelection(['power'], 'gpu-power', undefined)).toBeUndefined()
    expect(readSeriesSelection(['core:1'], 'cpu-cores', undefined)).toBeUndefined()
  })

  it('keeps the ids of a type this build does not implement', () => {
    expect(readSeriesSelection(['b', 4, 'a'], 'gpu-voltage', undefined)).toEqual(['b', 'a'])
    expect(readSeriesSelection([4], 'gpu-voltage', undefined)).toBeUndefined()
  })
})

describe('defaultSeries', () => {
  it('is the sum alone, but in a stack, which adds the parts up, and a table, which lists them', () => {
    const every = ['used', 'gpu', 'cpu', 'cache', 'free', 'swap', 'pressure']
    const shown = offeredForms('memory').map((form) => [form, defaultSeries('memory', form)])
    expect(Object.fromEntries(shown)).toEqual({
      figure: ['used'],
      gauge: ['used'],
      level: ['used'],
      line: ['used'],
      area: ['used'],
      columns: ['used'],
      stacked: every,
      table: every,
    })
    // Its Auto is a stack.
    expect(defaultSeries('memory', undefined)).toEqual(every)
  })

  it('is every series where the parts have no sum of their own', () => {
    expect(defaultSeries('disk-io', 'line')).toEqual(['read', 'write'])
    expect(defaultSeries('gpu-voltage', 'line')).toEqual([])
  })

  it('is what goes without saying: any other choice is stored, all of them too', () => {
    const every = ['used', 'gpu', 'cpu', 'cache', 'free', 'swap', 'pressure']
    expect(readSeriesSelection(['used'], 'memory', 'line')).toBeUndefined()
    expect(readSeriesSelection(['used'], 'memory', 'stacked')).toEqual(['used'])
    expect(readSeriesSelection(every, 'memory', 'line')).toEqual(every)
    expect(readSeriesSelection(every, 'memory', 'table')).toBeUndefined()
  })
})

describe('formDraws', () => {
  it('writes under a trend the totals that keep no history', () => {
    expect(formDraws('line', 'engine-cache', 'kv')).toBe(true)
    expect(formDraws('line', 'engine-cache', 'prefix-queries')).toBe(true)
    expect(formDraws('line', 'engine-latency', 'ttft')).toBe(true)
  })

  it('leaves out of a stack what is neither a part of the whole nor its top edge', () => {
    expect(formDraws('stacked', 'memory', 'cache')).toBe(true)
    expect(formDraws('stacked', 'memory', 'used')).toBe(true)
    expect(formDraws('stacked', 'memory', 'free')).toBe(false)
    // Written under it.
    expect(formDraws('stacked', 'memory', 'swap')).toBe(true)
  })

  it('leaves out of a gauge what has no full scale', () => {
    expect(formDraws('gauge', 'memory', 'used')).toBe(true)
    expect(formDraws('gauge', 'memory', 'gpu')).toBe(false)
  })

  it('leaves nothing out of a figure or a table', () => {
    for (const form of ['figure', 'table'] as const) {
      expect(formDraws(form, 'engine-cache', 'prefix-queries')).toBe(true)
    }
  })

  it('answers for the recommended form under automatic', () => {
    expect(formDraws(undefined, 'memory', 'free')).toBe(false)
    expect(formDraws(undefined, 'engine-experts', 'host-ram')).toBe(true)
  })

  it('draws no series the type does not have', () => {
    expect(formDraws(undefined, 'engine-cache', 'latte')).toBe(false)
    expect(formDraws('line', 'gpu-voltage', 'volts')).toBe(false)
  })
})

describe('showsTokenTotal', () => {
  it('is true of every type with a total of tokens, in any form', () => {
    const types = PANEL_TYPE_IDS.filter((type) => showsTokenTotal({ type }))
    expect(types).toEqual([
      'engine-prefill-throughput',
      'engine-decode-throughput',
      'engine-cache',
      'engine-spec-decode',
    ])
    for (const type of types) {
      for (const form of offeredForms(type)) expect(showsTokenTotal({ type, form })).toBe(true)
    }
  })

  it('goes by the series shown', () => {
    const shows = (...series: string[]) => showsTokenTotal({ type: 'engine-spec-decode', series })
    expect(shows('drafted')).toBe(true)
    expect(shows('live', 'accepted')).toBe(true)
    expect(shows('live')).toBe(false)
  })
})

describe('panelUsesWindow', () => {
  it('follows the chosen form', () => {
    expect(panelUsesWindow({ type: 'gpu-power', form: 'line' })).toBe(true)
    expect(panelUsesWindow({ type: 'gpu-power', form: 'gauge' })).toBe(false)
    expect(panelUsesWindow({ type: 'cpu-cores', form: 'heatmap' })).toBe(true)
    expect(panelUsesWindow({ type: 'cpu-cores', form: 'level' })).toBe(false)
  })

  it('reaches the low, peak and average of a figure or a table, where there is a history', () => {
    for (const form of ['figure', 'table'] as const) {
      expect(panelUsesWindow({ type: 'engine-latency', form })).toBe(true)
      expect(panelUsesWindow({ type: 'engine-slo-goodput', form })).toBe(false)
    }
    expect(panelUsesWindow({ type: 'cpu-cores', form: 'table' })).toBe(true)
  })

  it('follows the recommended form under automatic', () => {
    expect(panelUsesWindow({ type: 'gpu-utilization' })).toBe(true)
    // A gauge and a level, which show now.
    expect(panelUsesWindow({ type: 'gpu-power' })).toBe(false)
    expect(panelUsesWindow({ type: 'engine-slo-goodput' })).toBe(false)
  })

  it('takes a bespoke type’s own word for it', () => {
    expect(panelUsesWindow({ type: 'gpu-events' })).toBe(true)
    expect(panelUsesWindow({ type: 'logs' })).toBe(false)
    expect(panelUsesWindow({ type: 'engine-status' })).toBe(false)
    expect(panelUsesWindow({ type: 'gpu-voltage' })).toBe(false)
  })
})
