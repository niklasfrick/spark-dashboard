import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ProviderMark } from './engineIdentity'

describe('ProviderMark', () => {
  const logo = { url: 'https://cdn-avatars.huggingface.co/qwen.png', alt: 'Qwen' }

  it('shows the avatar it is given', () => {
    render(<ProviderMark logo={logo} />)
    const img = screen.getByRole('img', { name: 'Qwen' })
    expect(img).toHaveAttribute('src', logo.url)
    expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
  })

  it('leaves no broken image when the avatar fails to load', () => {
    render(<ProviderMark logo={logo} />)
    fireEvent.error(screen.getByRole('img', { name: 'Qwen' }))
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('has what stands in for it without an avatar or with a failing one, until there is another', () => {
    const fallback = <i>engine</i>
    const { rerender } = render(<ProviderMark logo={null} fallback={fallback} />)
    expect(screen.getByText('engine')).toBeInTheDocument()

    rerender(<ProviderMark logo={logo} fallback={fallback} />)
    expect(screen.queryByText('engine')).not.toBeInTheDocument()
    fireEvent.error(screen.getByRole('img', { name: 'Qwen' }))
    expect(screen.getByText('engine')).toBeInTheDocument()

    rerender(<ProviderMark logo={{ url: `${logo.url}?2`, alt: 'Meta' }} fallback={fallback} />)
    expect(screen.getByRole('img', { name: 'Meta' })).toBeInTheDocument()
    expect(screen.queryByText('engine')).not.toBeInTheDocument()
  })
})
