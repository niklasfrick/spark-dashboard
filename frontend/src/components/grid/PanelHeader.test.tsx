import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ConnectionLostContext } from '@/hooks/useConnectionLost'
import type { ElementSize } from '@/hooks/useElementSize'
import { makeReading } from '@/test/readings'
import { PanelHeader } from './PanelHeader'
import type { PanelHeader as Header } from './panelFrame'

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

function show(value: Header | null, size: ElementSize = MEDIUM, lost = false) {
  return render(
    <ConnectionLostContext.Provider value={lost}>
      <PanelHeader title="GPU temperature" header={value} size={size} />
    </ConnectionLostContext.Provider>,
  )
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
    expect(screen.getByText('Above 70 °C for 1 min 31 s')).toBeInTheDocument()
    expect(screen.getByText('75').closest('[data-state="warning"]')).not.toBeNull()
    // Out of sight, the source still belongs to the panel.
    expect(shown('GPU 0')).toBe(false)
  })

  it('fills itself when critical, and the value needs no plate of its own', () => {
    const { container } = show(header('critical'))
    expect(screen.getByText('Critical, above 85 °C for 1 min 31 s')).toBeInTheDocument()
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
    expect(screen.getByText('Temperature above 70 °C for 1 min 31 s')).toBeInTheDocument()
  })

  it('gives up every state while the connection is lost', () => {
    const { container } = show(header('critical'), MEDIUM, true)
    expect(shown('GPU 0')).toBe(true)
    expect(container.querySelector('[data-critical], [data-state]')).toBeNull()
    expect(screen.getByText('75')).toBeInTheDocument()
  })

  it('names each of several values, and writes a unit they share once', () => {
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
    expect(screen.getAllByText('MB/s')).toHaveLength(1)

    // Two rates that scaled apart each say theirs.
    rerender(<PanelHeader title="Disk" header={pair(900 * 1024)} size={MEDIUM} />)
    expect(screen.getByText('MB/s')).toBeInTheDocument()
    expect(screen.getByText('KB/s')).toBeInTheDocument()
  })
})
