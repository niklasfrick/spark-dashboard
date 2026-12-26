import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ProviderMark } from './engineIdentity'

describe('ProviderMark', () => {
  const logo = { url: 'https://cdn-avatars.huggingface.co/qwen.png', alt: 'Qwen' }

  it('shows the avatar it is given in grey, because a brand is not a state', () => {
    render(<ProviderMark logo={logo} />)
    const img = screen.getByRole('img', { name: 'Qwen' })
    expect(img).toHaveAttribute('src', logo.url)
    expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
    expect(img).toHaveClass('grayscale')
  })

  it('hides itself when the avatar fails to load, leaving no broken image', () => {
    render(<ProviderMark logo={logo} />)
    const img = screen.getByRole('img', { name: 'Qwen' })
    fireEvent.error(img)
    expect(img).not.toBeVisible()
  })
})
