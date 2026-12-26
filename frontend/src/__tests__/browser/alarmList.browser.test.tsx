import '@/index.css'
import { afterEach, describe, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { render, screen, waitFor, within } from '@testing-library/react'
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

function renderIn(width: number | string, onJump: (panelId: string) => void = () => {}) {
  return render(
    <div data-testid="room" style={{ width, display: 'flex' }}>
      <AlarmList alarms={ALARMS} onJump={onJump} />
    </div>,
  )
}

describe('more alarms than the header has room for', () => {
  it('keeps the worst in view and counts the rest behind a button', async () => {
    const jumped: string[] = []
    renderIn(500, (panelId) => jumped.push(panelId))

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

  it('shows them all, a thumb high and across the screen, on a phone', async () => {
    await browserPage.viewport(390, 844)
    renderIn('100%')

    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(ALARMS.length))
    const room = screen.getByTestId('room').getBoundingClientRect()
    for (const button of screen.getAllByRole('button')) {
      const box = button.getBoundingClientRect()
      expect(box.height).toBe(44)
      expect(box.width).toBeCloseTo(room.width, 0)
    }
  })
})
