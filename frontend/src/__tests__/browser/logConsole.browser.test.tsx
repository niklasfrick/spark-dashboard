import '@/index.css'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { LogConsole } from '@/components/LogConsole'

// Following the newest line is a matter of real scroll offsets.
describe('the log console', () => {
  const lines = Array.from({ length: 60 }, (_, index) => `INFO: line ${index}`)

  function Console({ upTo }: { upTo: number }) {
    return (
      <div style={{ width: 480, height: 240 }}>
        <LogConsole stream={{ status: 'connected', lines: lines.slice(0, upTo) }} />
      </div>
    )
  }

  it('follows the newest line until the operator scrolls away, and back on request', async () => {
    const { rerender } = render(<Console upTo={50} />)
    const box = screen.getByRole('group', { name: 'Log lines' })
    const left = () => box.scrollHeight - box.scrollTop - box.clientHeight
    expect(left()).toBeLessThan(1)

    rerender(<Console upTo={55} />)
    expect(left()).toBeLessThan(1)

    box.scrollTop = 0
    const newest = await screen.findByRole('button', { name: 'Go to the newest line' })
    rerender(<Console upTo={60} />)
    expect(box.scrollTop).toBe(0)

    fireEvent.click(newest)
    await waitFor(() => expect(left()).toBeLessThan(1))
    expect(newest).not.toBeInTheDocument()
  })

  it('has its filter as wide as it was however many lines match', () => {
    const { rerender } = render(<Console upTo={9} />)
    const filter = screen.getByRole('searchbox', { name: 'Filter lines' })
    fireEvent.change(filter, { target: { value: 'INFO' } })
    const { width } = filter.getBoundingClientRect()

    rerender(<Console upTo={60} />)
    expect(screen.getByText('60 of 60')).toBeInTheDocument()
    expect(filter.getBoundingClientRect().width).toBe(width)
  })

  it('stays inside its panel in a browser without the CSS round()', () => {
    render(<Console upTo={60} />)
    const box = screen.getByRole('group', { name: 'Log lines' })
    // Such a browser drops the declaration it cannot read.
    box.style.maxHeight = ''
    const ground = box.parentElement!.getBoundingClientRect()
    expect(box.getBoundingClientRect().bottom).toBeLessThanOrEqual(ground.bottom)
    expect(box.scrollHeight).toBeGreaterThan(box.clientHeight)
  })
})
