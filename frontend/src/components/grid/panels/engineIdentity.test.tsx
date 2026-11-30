import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ProviderMark } from './engineIdentity'

describe('ProviderMark', () => {
  const logo = { url: 'https://cdn-avatars.huggingface.co/qwen.png', alt: 'Qwen' }

  it('renders the avatar it is given, filling its tile', () => {
    render(<ProviderMark logo={logo} size="lg" />)
    const img = screen.getByRole('img', { name: 'Qwen' })
    expect(img).toHaveAttribute('src', logo.url)
    expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
    expect(img).toHaveClass('h-7', 'w-7', 'rounded', 'object-cover')
  })

  it('hides itself when the avatar fails to load, leaving no broken image', () => {
    render(<ProviderMark logo={logo} />)
    const img = screen.getByRole('img', { name: 'Qwen' })
    fireEvent.error(img)
    expect(img).not.toBeVisible()
  })
})
