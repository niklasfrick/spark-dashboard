import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ElementSize } from '@/hooks/useElementSize'
import { makeReading } from '@/test/readings'
import { PanelHeader } from './PanelHeader'
import type { PanelHeader as Header } from './panelFrame'
import { eachFigurePx } from './panels/mode'

const MEDIUM = { width: 320, height: 240 }
const SMALL = { width: 150, height: 110 }

const temperature = makeReading({
  label: 'Temperature',
  unit: 'celsius',
  now: { state: 'value', value: 75 },
  limits: { warning: 70, critical: 85 },
})

function header(level?: 'warning' | 'critical'): Header {
  return {
    source: 'GPU 0',
    figures: 'one',
    readings: [temperature],
    excursions: level ? [{ reading: temperature, state: { level, since: 1000 } }] : [],
    at: 92_000,
  }
}

function show(value: Header | null, size: ElementSize = MEDIUM) {
  return render(<PanelHeader title="GPU temperature" header={value} size={size} />)
}

const shown = (text: string) => !screen.getByText(text).closest('.sr-only')

describe('PanelHeader', () => {
  it('says what the value is read from, and nothing about a state in range', () => {
    show(header())
    expect(shown('GPU 0')).toBe(true)
    expect(screen.getByText('75')).toBeInTheDocument()
    expect(screen.getByText('75').closest('[data-state]')).toBeNull()
  })

  it('puts a warning on a plate, in words, and for how long', () => {
    show(header('warning'))
    expect(screen.getByTitle('Above 70 °C for 1 min 31 s')).toBeInTheDocument()
    expect(screen.getByText('75').closest('[data-state="warning"]')).not.toBeNull()
    // Out of sight, the source still belongs to the panel.
    expect(shown('GPU 0')).toBe(false)
  })

  it('fills itself when critical, and the value needs no plate of its own', () => {
    const { container } = show(header('critical'))
    expect(screen.getByTitle('Critical, above 85 °C for 1 min 31 s')).toBeInTheDocument()
    expect(container.querySelector('[data-critical]')).not.toBeNull()
    expect(screen.getByText('75').closest('[data-state]')).toBeNull()
  })

  it('drops the duration under 300 px', () => {
    show(header('warning'), { width: 260, height: 240 })
    expect(screen.getByText('Above 70 °C')).toBeInTheDocument()
  })

  it('keeps the words for a screen reader in a small panel', () => {
    show(header('warning'), SMALL)
    expect(shown('GPU 0')).toBe(false)
    expect(shown('Above 70 °C')).toBe(false)
    expect(screen.getByText('75').closest('[data-state="warning"]')).not.toBeNull()
  })

  it('names the series on a panel of several', () => {
    show({ ...header('warning'), several: true })
    expect(screen.getByTitle('Temperature above 70 °C for 1 min 31 s')).toBeInTheDocument()
  })

  it('names each of several values, and writes each unit that can change', () => {
    const rate = (id: string, value: number) =>
      makeReading({ id, label: id, unit: 'bytes-per-sec', max: null, now: { state: 'value', value } })
    const pair = (write: number): Header => ({
      source: 'nvme0n1',
      figures: 'each',
      readings: [rate('Read', 12 * 1024 ** 2), rate('Write', write)],
    })

    const { rerender } = show(pair(3 * 1024 ** 2))
    expect(screen.getByText('Read')).toBeInTheDocument()
    expect(screen.getByText('Write')).toBeInTheDocument()
    // Once each, or the second rate would move when it scales apart.
    expect(screen.getAllByText('MB/s')).toHaveLength(2)

    rerender(<PanelHeader title="Disk" header={pair(900 * 1024)} size={MEDIUM} />)
    expect(screen.getByText('MB/s')).toBeInTheDocument()
    expect(screen.getByText('KB/s')).toBeInTheDocument()
  })

  it('has a row with the name, the value and the unit of each that does not fit beside the others', () => {
    const readings = ['Live', 'Avg', 'Per request'].map((id, i) =>
      makeReading({ id, label: id, unit: 'tokens-per-sec', max: null, now: { state: 'value', value: 74_222 + i } }),
    )
    show({ source: 'vLLM', figures: 'rows', readings }, { width: 232, height: 270 })
    const rows = screen.getAllByRole('term').map((name) => name.parentElement!.textContent)
    expect(rows).toEqual(['Live74,222tok/s', 'Avg74,223tok/s', 'Per request74,224tok/s'])
  })

  it('shrinks several values rather than push the title out', () => {
    const wide = (id: string) =>
      makeReading({ id, label: id, unit: 'tokens-per-sec', max: null, now: { state: 'value', value: 12_345 } })
    const readings = ['Live', 'Avg', 'Per request'].map(wide)
    const px = (width: number) => {
      const size = { width, height: 350 }
      const { container, unmount } = show({ source: 'vLLM', figures: 'each', readings }, size)
      const { fontSize } = container.querySelector('b')!.style
      unmount()
      return parseFloat(fontSize)
    }
    expect(px(1200)).toBe(eachFigurePx('large'))
    expect(px(620)).toBeLessThan(px(1200))
    expect(px(620)).toBeGreaterThanOrEqual(18)
  })

  it('has its controls beside the titles, except in a small panel and in edit mode', () => {
    const value: Header = { ...header(), actions: <button>Average</button> }
    const { rerender } = show(value)
    expect(screen.getByRole('button', { name: 'Average' })).toBeInTheDocument()

    rerender(<PanelHeader title="Latency" header={value} size={SMALL} />)
    expect(screen.queryByRole('button', { name: 'Average' })).not.toBeInTheDocument()

    rerender(
      <PanelHeader
        title="Latency"
        header={value}
        size={MEDIUM}
        controls={<button>Settings</button>}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Average' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()
  })
})
