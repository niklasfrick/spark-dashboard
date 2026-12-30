import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MetricsStoreContext } from '@/hooks/useMetricsStore'
import type { ElementSize } from '@/hooks/useElementSize'
import type { ValueForm } from '@/lib/dashboard/forms'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { MetricsHistoryStore, type DataPoint } from '@/lib/metricsHistoryStore'
import { makeReading } from '@/test/readings'
import { bodyBox } from '../panels/mode'
import { CellsForm } from './CellsForm'
import { FigureForm } from './FigureForm'
import { GaugeForm } from './GaugeForm'
import { LevelForm } from './LevelForm'
import { TableForm } from './TableForm'
import type { ValueFormProps } from './figure'

const FORMS = {
  figure: FigureForm,
  gauge: GaugeForm,
  level: LevelForm,
  cells: CellsForm,
  table: TableForm,
}

/** Keeps the samples under every key that has a history, and a 900 from just
 *  before the window, which a read for a chart includes. */
class Samples extends MetricsHistoryStore {
  private readonly samples: readonly number[]
  constructor(samples: readonly number[]) {
    super()
    this.samples = samples
  }
  override getChartData(): DataPoint[] {
    const inWindow = this.samples.map((value, i) => ({ timestamp: i * 1000, value }))
    return [{ timestamp: -299_000, value: 900 }, ...inWindow]
  }
}

function show(
  form: ValueForm,
  readings: SeriesReading[],
  panel: ElementSize = { width: 320, height: 240 },
  outside: ValueFormProps['outside'] = [],
  samples: readonly number[] = [100, 200, 150],
) {
  const Form = FORMS[form]
  return render(
    <MetricsStoreContext.Provider value={new Samples(samples)}>
      <Form
        readings={readings}
        size={bodyBox(panel, 'none')}
        panel={panel}
        window="5m"
        outside={outside}
      />
    </MetricsStoreContext.Provider>,
  )
}

const power = makeReading({
  id: 'power',
  label: 'GPU power',
  unit: 'watts',
  now: { state: 'value', value: 250 },
  max: 300,
  limits: { warning: 240, critical: 285 },
})
const silent = makeReading({
  id: 'queue',
  label: 'Queue',
  unit: 'ms',
  now: { state: 'not-reported' },
  history: null,
})
const early = makeReading({ id: 'batch', label: 'Batch', now: { state: 'pending' }, history: null })
const warned = [{ reading: power, state: { level: 'warning', since: 0 } as const }]

describe('every form of current values', () => {
  it.each(['figure', 'gauge', 'level', 'table'] as const)(
    'as a %s writes the value with its unit, and puts a state on it',
    (form) => {
      show(form, [power], undefined, warned)
      expect(screen.getByText('250').closest('[data-state="warning"]')).not.toBeNull()
      expect(screen.getByText('W')).toBeInTheDocument()
    },
  )

  it.each(['figure', 'gauge', 'level', 'table'] as const)(
    'as a %s of several names each, and says in words what one does not give',
    (form) => {
      show(form, [power, silent, early], { width: 620, height: 380 })
      expect(screen.getByText('GPU power')).toBeInTheDocument()
      expect(screen.getByText('Queue')).toBeInTheDocument()
      expect(screen.getByText('not reported')).toBeInTheDocument()
      expect(screen.getByText('no reading yet')).toBeInTheDocument()
    },
  )

  it.each(['figure', 'gauge', 'level', 'table'] as const)(
    'as a %s has the word a series gives for what is missing',
    (form) => {
      show(form, [power, { ...silent, now: { state: 'not-reported', word: 'unavailable' } }], { width: 620, height: 380 })
      expect(screen.getByText('unavailable')).toBeInTheDocument()
      expect(screen.queryByText('not reported')).not.toBeInTheDocument()
    },
  )

  it.each(['gauge', 'level'] as const)('as a %s draws no scale for one that is not reported, and keeps that of one to come', (form) => {
    const { container } = show(
      form,
      [power, { ...silent, max: 100 }, { ...early, max: 100 }],
      { width: 620, height: 380 },
    )
    expect(container.querySelectorAll('svg')).toHaveLength(2)
  })
})

describe('FigureForm', () => {
  it('has the low, the peak and the average of the window below it', () => {
    show('figure', [power])
    for (const [name, value] of [['Low', '100'], ['Peak', '200'], ['Average', '150']]) {
      expect(screen.getByText(name).nextSibling).toHaveTextContent(value)
    }
  })

  it('drops the average in a narrow panel, and all three in a low one', () => {
    show('figure', [power], { width: 240, height: 240 })
    expect(screen.queryByText('Average')).not.toBeInTheDocument()
    expect(screen.getByText('Peak')).toBeInTheDocument()

    show('figure', [{ ...power, label: 'Low panel' }], { width: 300, height: 140 })
    expect(screen.getAllByText('Peak')).toHaveLength(1)
  })
})

describe('a number that scaled to another unit than the value', () => {
  const GIB = 1024 ** 3
  const ttft = makeReading({
    label: 'TTFT',
    unit: 'ms',
    max: null,
    now: { state: 'value', value: 210 },
  })
  const used = makeReading({
    label: 'Used',
    unit: 'bytes',
    now: { state: 'value', value: 900 * 1024 ** 2 },
    max: 128 * GIB,
    limits: { warning: 0.8 * 128 * GIB, critical: 0.95 * 128 * GIB },
  })
  const under = (name: string) => screen.getByText(name).nextElementSibling!.textContent

  it('is written with its unit under a figure', () => {
    show('figure', [ttft], undefined, [], [180, 4200, 210])
    expect([under('Low'), under('Peak'), under('Average')]).toEqual(['180 ms', '4.20 s', '1.53 s'])
  })

  it('keeps the peak under a figure too narrow for the low beside it', () => {
    const rate = { ...ttft, unit: 'bytes-per-sec', now: { state: 'value', value: 2048 } } as const
    show('figure', [rate], { width: 200, height: 240 }, [], [310e6, 250e9, 320e6])
    expect(under('Peak')).toBe('232.8 GB/s')
    expect(screen.queryByText('Low')).toBeNull()
  })

  it.each(['gauge', 'level'] as const)('is in the unit of the scale of a %s', (form) => {
    show(form, [used], { width: 560, height: 400 })
    expect(screen.getByText(/^102\.4/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Used 0.9 GB of 128' })).toBeInTheDocument()
  })

  it('leaves the scale bare where both are in one unit', () => {
    show('gauge', [{ ...used, now: { state: 'value', value: 61 * GIB } }], {
      width: 560,
      height: 400,
    })
    expect(screen.getByText('102.4')).toBeInTheDocument()
  })

  it('is never without it in a table, however narrow', () => {
    show('table', [ttft, { ...ttft, id: 'e2e', now: { state: 'value', value: 4200 } }], {
      width: 70,
      height: 200,
    })
    for (const unit of ['ms', 's']) expect(screen.getByText(unit)).not.toHaveClass('sr-only')
  })
})

describe('GaugeForm and LevelForm', () => {
  it.each(['gauge', 'level'] as const)('a %s says what the value is of', (form) => {
    show(form, [power])
    expect(screen.getByRole('img', { name: 'GPU power 250 W of 300' })).toBeInTheDocument()
  })

  it.each(['gauge', 'level'] as const)('a %s numbers its scale at the limits', (form) => {
    show(form, [power], { width: 620, height: 380 })
    const scale = within(screen.getByRole('img'))
    expect(scale.getByText('0')).toBeInTheDocument()
    expect(scale.getByText(form === 'level' ? '240 warning' : '240')).toBeInTheDocument()
  })

  it('holds a limit beside the end of its scale by that end', () => {
    const limits = { warning: 150, critical: 285 }
    show('level', [{ ...power, limits }], { width: 620, height: 380 })
    const label = screen.getByText('285 critical')
    expect(label).toHaveAttribute('text-anchor', 'end')
    expect(label).toHaveAttribute('x', `${bodyBox({ width: 620, height: 380 }, 'none').width}`)
  })

  it.each(['gauge', 'level'] as const)('a %s with no value has no pointer', (form) => {
    const { container } = show(form, [{ ...power, now: { state: 'pending' } }])
    expect(container.querySelector('.fill-ink')).toBeNull()
  })

  it('leaves the value to the header in a low, wide panel', () => {
    show('level', [power], { width: 300, height: 110 })
    expect(screen.queryByText('250')).not.toBeInTheDocument()
  })
})

describe('CellsForm', () => {
  const cores = [12, 88, 100].map((value, i) =>
    makeReading({ id: `core:${i}`, label: `Core ${i}`, now: { state: 'value', value } }),
  )

  it('shades each cell by its value', () => {
    show('cells', cores)
    const steps = screen.getAllByRole('listitem').map(({ style }) => style.background)
    expect(steps).toEqual(['var(--heat-1)', 'var(--heat-5)', 'var(--heat-5)'])
  })

  it('still says each value where a cell is too small to hold one', () => {
    const { container } = show('cells', cores, { width: 60, height: 50 })
    expect(container.querySelectorAll('li')[1]).toHaveTextContent('Core 188 %')
    expect(screen.getByTitle('Core 1: 88 %')).toBeInTheDocument()
  })
})

describe('TableForm', () => {
  it('has the average and the peak where any reading has a history', () => {
    show('table', [power, silent], { width: 400, height: 240 })
    const row = screen.getByRole('row', { name: /GPU power/ })
    expect(within(row).getAllByRole('cell').map(({ textContent }) => textContent)).toEqual([
      '250W',
      '150',
      '200',
    ])
  })

  it('has only the names and values where none has, or the panel is small or narrow', () => {
    show('table', [silent])
    show('table', [power], { width: 150, height: 110 })
    show('table', [power], { width: 220, height: 200 })
    expect(screen.queryByText('Peak')).not.toBeInTheDocument()
  })
})
