import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ConfirmAction, type ConfirmActionProps } from '@/components/ui/ConfirmAction'

function renderConfirm(props: Partial<ConfirmActionProps> = {}) {
  const onConfirm = props.onConfirm ?? vi.fn()
  render(
    <ConfirmAction
      action="Delete page"
      question="Delete “Watch” and its 3 panels? This cannot be undone."
      label="Confirm delete"
      {...props}
      onConfirm={onConfirm}
    />,
  )
  return onConfirm
}

const trigger = () => screen.getByRole('button', { name: 'Delete page' })
const question = () => screen.queryByRole('group', { name: 'Confirm delete' })
const cancel = () => screen.getByRole('button', { name: 'Cancel' })

describe('ConfirmAction', () => {
  afterEach(() => {
    document.onkeydown = null
  })

  it('asks in place on the first click, naming what goes, and does nothing yet', async () => {
    const onConfirm = renderConfirm()

    await userEvent.click(trigger())

    expect(question()).toHaveTextContent('Delete “Watch” and its 3 panels? This cannot be undone.')
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('moves focus to Cancel, so a second Enter backs out', async () => {
    const onConfirm = renderConfirm()

    trigger().focus()
    await userEvent.keyboard('{Enter}')
    expect(cancel()).toHaveFocus()
    await userEvent.keyboard('{Enter}')

    expect(question()).not.toBeInTheDocument()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('puts the button back on Cancel and returns focus to it', async () => {
    const onConfirm = renderConfirm()

    await userEvent.click(trigger())
    await userEvent.click(cancel())

    expect(question()).not.toBeInTheDocument()
    expect(trigger()).toHaveFocus()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('backs out on Escape without closing whatever holds it', async () => {
    const outside = vi.fn()
    document.onkeydown = outside
    renderConfirm()

    await userEvent.click(trigger())
    await userEvent.keyboard('{Escape}')

    expect(question()).not.toBeInTheDocument()
    expect(trigger()).toHaveFocus()
    expect(outside).not.toHaveBeenCalled()

    // Once the question is gone, Escape is the container's again.
    await userEvent.keyboard('{Escape}')
    expect(outside).toHaveBeenCalledTimes(1)
  })

  it('does it on the danger button, which reads as the action unless told otherwise', async () => {
    const onConfirm = renderConfirm()

    await userEvent.click(trigger())
    await userEvent.click(screen.getByRole('button', { name: 'Delete page' }))

    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('labels the danger button with `confirm` when given', async () => {
    const onConfirm = renderConfirm({ confirm: 'Delete it' })

    await userEvent.click(trigger())
    await userEvent.click(screen.getByRole('button', { name: 'Delete it' }))

    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('neither asks nor acts when disabled, but can still be backed out of', async () => {
    const onConfirm = vi.fn()
    const { rerender } = render(
      <ConfirmAction action="Delete page" question="Sure?" label="Confirm delete" onConfirm={onConfirm} />,
    )
    expect(trigger()).toBeEnabled()

    await userEvent.click(trigger())
    rerender(
      <ConfirmAction
        action="Delete page"
        question="Sure?"
        label="Confirm delete"
        disabled
        onConfirm={onConfirm}
      />,
    )
    expect(screen.getByRole('button', { name: 'Delete page' })).toBeDisabled()
    expect(cancel()).toBeEnabled()
    await userEvent.click(cancel())

    expect(trigger()).toBeDisabled()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('holds both buttons while the action is in flight, then puts the button back', async () => {
    let settle!: () => void
    const onConfirm = vi.fn(() => new Promise<void>((resolve) => (settle = resolve)))
    renderConfirm({ onConfirm })

    await userEvent.click(trigger())
    await userEvent.click(screen.getByRole('button', { name: 'Delete page' }))

    expect(screen.getByRole('button', { name: 'Delete page' })).toBeDisabled()
    expect(cancel()).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    expect(question()).toBeInTheDocument()

    settle()
    await waitFor(() => expect(question()).not.toBeInTheDocument())
    expect(trigger()).toBeEnabled()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('focuses the button on mount only when asked to', () => {
    renderConfirm({ autoFocus: true })
    expect(trigger()).toHaveFocus()
  })
})
