import { describe, expect, it, vi } from 'vitest'
// Real key presses: whether Tab reaches a dialog that renders at the end of the
// document is the browser's own doing.
import { userEvent } from 'vitest/browser'
import { render, screen } from '@testing-library/react'
import { PanelPalette } from '@/components/grid/PanelPalette'
import { NewPageControl } from '@/components/pages/NewPageControl'

const open = async (name: string) => {
  screen.getByRole('button', { name }).focus()
  await userEvent.keyboard('{Enter}')
  return screen.findByRole('dialog')
}

describe('a popover opened from the keyboard', () => {
  it('has the focus, so that Tab goes on to its controls, and gives it back', async () => {
    const onAdd = vi.fn()
    render(
      <>
        <PanelPalette onAdd={onAdd} />
        <button>Save layout</button>
      </>,
    )
    const dialog = await open('Add panel')
    expect(dialog).toHaveFocus()

    await userEvent.keyboard('{Tab}')
    expect(screen.getByRole('button', { name: 'GPU utilization' })).toHaveFocus()
    await userEvent.keyboard('{Tab}{Enter}')
    expect(onAdd).toHaveBeenCalledWith('gpu-temperature')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add panel' })).toHaveFocus()

    await open('Add panel')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add panel' })).toHaveFocus()
    await userEvent.keyboard('{Tab}')
    expect(screen.getByRole('button', { name: 'Save layout' })).toHaveFocus()
  })

  it('leaves the focus with the field that asked for it', async () => {
    render(<NewPageControl pages={[]} readOnly={false} busy={false} onCreate={async () => true} />)
    await open('Add page')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus()
  })

  it('has the focus itself where that field is disabled', async () => {
    render(<NewPageControl pages={[]} readOnly busy={false} onCreate={async () => true} />)
    expect(await open('Add page')).toHaveFocus()
  })
})
