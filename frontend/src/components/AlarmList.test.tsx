import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AlarmList, type Alarm } from './AlarmList'

const temperature: Alarm = {
  id: 'temp',
  panelId: 'temp',
  level: 'warning',
  label: 'GPU temperature',
  value: '75 °C',
}
const cache: Alarm = { id: 'cache', panelId: 'cache', level: 'critical', label: 'KV cache', value: '92 %' }

afterEach(() => vi.unstubAllGlobals())

describe('the alarms in the header', () => {
  it('says that nothing is wrong when nothing is, to a screen reader alone', () => {
    render(<AlarmList alarms={[]} onJump={() => {}} />)

    expect(screen.getByRole('status')).toHaveTextContent('No limit exceeded')
    expect(screen.getByRole('status')).toHaveClass('sr-only')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('lists every value outside its limits, worst first, and goes to its panel', async () => {
    const onJump = vi.fn()
    render(<AlarmList alarms={[temperature, cache]} onJump={onJump} />)

    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'KV cache 92 %',
      'GPU temperature 75 °C',
    ])
    await userEvent.click(screen.getByRole('button', { name: /GPU temperature/ }))
    expect(onJump).toHaveBeenCalledWith(temperature)
  })

  it('announces a change of state, and not each new value', () => {
    const { rerender } = render(<AlarmList alarms={[temperature]} onJump={() => {}} />)
    const announced = screen.getByRole('status').textContent
    expect(announced).toContain('GPU temperature warning')

    rerender(<AlarmList alarms={[{ ...temperature, value: '76 °C' }]} onJump={() => {}} />)
    expect(screen.getByRole('status').textContent).toBe(announced)

    rerender(
      <AlarmList
        alarms={[{ ...temperature, level: 'critical', value: '86 °C' }]}
        onJump={() => {}}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('GPU temperature critical')
  })
})
