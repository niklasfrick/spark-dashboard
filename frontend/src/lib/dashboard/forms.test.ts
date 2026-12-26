import { describe, expect, it } from 'vitest'
import { PANEL_DESCRIPTIONS } from './descriptions'
import {
  FORM_LABEL,
  formDraws,
  isTrendForm,
  offeredForms,
  panelUsesWindow,
  PANEL_FORMS,
  readForm,
  readSeriesSelection,
  selectableSeries,
  type PanelForm,
} from './forms'
import { PANEL_TYPE_IDS } from './panels'

const SCALE_AND_TREND: PanelForm[] = ['figure', 'gauge', 'level', 'line', 'area', 'columns']

/** What each panel type offers in its settings, written out: the rules derive
 *  it, and this is what an operator should find there. */
const OFFERED: Record<string, PanelForm[]> = {
  'gpu-utilization': SCALE_AND_TREND,
  'gpu-temperature': SCALE_AND_TREND,
  'gpu-power': SCALE_AND_TREND,
  'gpu-clock': ['figure', 'line', 'area', 'columns'],
  'gpu-memory': SCALE_AND_TREND,
  'gpu-fan': SCALE_AND_TREND,
  'gpu-pcie': ['figure', 'line', 'area', 'columns', 'stacked', 'table'],
  'cpu-utilization': SCALE_AND_TREND,
  'cpu-cores': ['level', 'heatmap', 'cells'],
  memory: [...SCALE_AND_TREND, 'stacked', 'table'],
  'disk-io': ['figure', 'line', 'area', 'columns', 'stacked', 'table'],
  'network-io': ['figure', 'line', 'area', 'columns', 'stacked', 'table'],
  'engine-prefill-throughput': ['figure', 'line', 'area', 'columns', 'table'],
  'engine-decode-throughput': ['figure', 'line', 'area', 'columns', 'table'],
  'engine-latency': ['figure', 'line', 'area', 'columns', 'table'],
  'engine-slo-goodput': ['figure', 'gauge', 'level', 'table'],
  'engine-requests': ['figure', 'line', 'area', 'columns', 'stacked', 'table'],
  'engine-cache': [...SCALE_AND_TREND, 'table'],
  'engine-spec-decode': [...SCALE_AND_TREND, 'table'],
  'engine-experts': [...SCALE_AND_TREND, 'table'],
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
    expect(readSeriesSelection(['itl', 'ttft', 'itl'], 'engine-latency')).toEqual(['ttft', 'itl'])
  })

  it('drops ids the type does not have', () => {
    expect(readSeriesSelection(['ttft', 'latte', 7], 'engine-latency')).toEqual(['ttft'])
  })

  it('reads everything, nothing and nonsense as all of them', () => {
    expect(readSeriesSelection(['write', 'read'], 'disk-io')).toBeUndefined()
    expect(readSeriesSelection([], 'disk-io')).toBeUndefined()
    expect(readSeriesSelection(['latte'], 'disk-io')).toBeUndefined()
    expect(readSeriesSelection('read', 'disk-io')).toBeUndefined()
    expect(readSeriesSelection(undefined, 'disk-io')).toBeUndefined()
  })

  it('stores no selection for a type without a choice', () => {
    expect(readSeriesSelection(['power'], 'gpu-power')).toBeUndefined()
    expect(readSeriesSelection(['core:1'], 'cpu-cores')).toBeUndefined()
  })

  it('keeps the ids of a type this build does not implement', () => {
    expect(readSeriesSelection(['b', 4, 'a'], 'gpu-voltage')).toEqual(['b', 'a'])
    expect(readSeriesSelection([4], 'gpu-voltage')).toBeUndefined()
  })
})

describe('formDraws', () => {
  it('leaves out of a trend the series that keep no history', () => {
    expect(formDraws('line', 'engine-cache', 'kv')).toBe(true)
    expect(formDraws('line', 'engine-cache', 'prefix-queries')).toBe(false)
    expect(formDraws('line', 'engine-latency', 'ttft')).toBe(true)
  })

  it('leaves out of a stack what is not part of the whole', () => {
    expect(formDraws('stacked', 'memory', 'cache')).toBe(true)
    expect(formDraws('stacked', 'memory', 'free')).toBe(false)
    expect(formDraws('stacked', 'memory', 'used')).toBe(false)
  })

  it('counts the parts that segment a gauge as drawn', () => {
    expect(formDraws('gauge', 'memory', 'used')).toBe(true)
    expect(formDraws('gauge', 'memory', 'gpu')).toBe(true)
    expect(formDraws('gauge', 'memory', 'free')).toBe(false)
  })

  it('leaves nothing out of a figure, a table or automatic', () => {
    for (const form of ['figure', 'table', undefined] as const) {
      expect(formDraws(form, 'engine-cache', 'prefix-queries')).toBe(true)
    }
  })

  it('draws no series the type does not have', () => {
    expect(formDraws(undefined, 'engine-cache', 'latte')).toBe(false)
    expect(formDraws('line', 'gpu-voltage', 'volts')).toBe(false)
  })
})

describe('panelUsesWindow', () => {
  it('follows the chosen form', () => {
    expect(panelUsesWindow({ type: 'gpu-power', form: 'line' })).toBe(true)
    expect(panelUsesWindow({ type: 'gpu-power', form: 'gauge' })).toBe(false)
    expect(panelUsesWindow({ type: 'gpu-power', form: 'figure' })).toBe(false)
    expect(panelUsesWindow({ type: 'cpu-cores', form: 'heatmap' })).toBe(true)
    expect(panelUsesWindow({ type: 'cpu-cores', form: 'level' })).toBe(false)
  })

  it('needs a history under a table or automatic', () => {
    expect(panelUsesWindow({ type: 'gpu-power' })).toBe(true)
    expect(panelUsesWindow({ type: 'engine-latency', form: 'table' })).toBe(true)
    expect(panelUsesWindow({ type: 'engine-slo-goodput' })).toBe(false)
    expect(panelUsesWindow({ type: 'engine-slo-goodput', form: 'table' })).toBe(false)
    // Automatic is cells there, which show now.
    expect(panelUsesWindow({ type: 'cpu-cores' })).toBe(false)
  })

  it('takes a bespoke type’s own word for it', () => {
    expect(panelUsesWindow({ type: 'gpu-events' })).toBe(true)
    expect(panelUsesWindow({ type: 'logs' })).toBe(false)
    expect(panelUsesWindow({ type: 'gpu-voltage' })).toBe(false)
  })
})
