import '@/index.css'
import { afterEach, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AlarmList, type Alarm } from '@/components/AlarmList'

// How many alarms the header has room for, which is a question of measured
// widths, and the column they are on a phone.

const ALARMS: Alarm[] = Array.from({ length: 6 }, (_, index) => ({
  id: `value-${index}`,
  panelId: `panel-${index}`,
  level: index === 5 ? 'critical' : 'warning',
  label: `Temperature ${index}`,
  value: '75 °C',
}))

const desktop = { width: window.innerWidth, height: window.innerHeight }
afterEach(() => browserPage.viewport(desktop.width, desktop.height))

function renderIn(width: number | string, onJump: (alarm: Alarm) => void = () => {}) {
  return render(
    <div data-testid="room" style={{ width, display: 'flex' }}>
      <AlarmList alarms={ALARMS} onJump={onJump} />
    </div>,
  )
}

describe('more alarms than the header has room for', () => {
  it('keeps the worst in view and counts the rest behind a button', async () => {
    const jumped: string[] = []
    renderIn(500, ({ panelId }) => jumped.push(panelId))

    const more = await screen.findByRole('button', { name: /more$/ })
    const shown = screen.getAllByRole('button').filter((button) => button !== more)
    expect(shown[0]).toHaveTextContent('Temperature 5')
    expect(more.getBoundingClientRect().right).toBeLessThanOrEqual(
      screen.getByTestId('room').getBoundingClientRect().right,
    )

    await userEvent.click(more)
    const rest = within(screen.getByRole('dialog')).getAllByRole('button')
    expect(shown.length + rest.length).toBe(ALARMS.length)

    await userEvent.click(rest.at(-1)!)
    expect(jumped).toEqual(['panel-4'])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('takes two lines of a phone, a thumb high each, and counts the rest', async () => {
    await browserPage.viewport(390, 844)
    renderIn('100%')

    await screen.findByRole('button', { name: '4 more' })
    const room = screen.getByTestId('room').getBoundingClientRect()
    const [worst, second, more, ...others] = screen
      .getAllByRole('button')
      .map((button) => button.getBoundingClientRect())
    expect(others).toEqual([])
    expect(worst.width).toBeCloseTo(room.width, 0)
    expect(second.top).toBe(more.top)
    expect(more.right).toBeCloseTo(room.right, 0)
    expect(room.height).toBe(2 * 44 + 4)
    for (const { height } of [worst, second, more]) expect(height).toBe(44)
  })
})
