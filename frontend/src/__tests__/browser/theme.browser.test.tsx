import { afterEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeSwitch } from '@/components/ThemeSwitch'
import '@/index.css'

const meta = document.createElement('meta')
meta.name = 'theme-color'

afterEach(() => meta.remove())

/** `#0F1214` as the browser reports it. */
function rgb(hex: string): string {
  const channels = hex.match(/\w\w/g)!.map((pair) => parseInt(pair, 16))
  return `rgb(${channels.join(', ')})`
}

describe('the browser chrome', () => {
  it('is the page colour of the stylesheet, in both themes', async () => {
    document.head.append(meta)
    window.localStorage.setItem('spark-dashboard:theme', 'day')
    render(<ThemeSwitch />)

    const day = getComputedStyle(document.documentElement).backgroundColor
    expect(rgb(meta.content)).toBe(day)

    await userEvent.click(screen.getByRole('button', { name: 'Night theme' }))
    const night = getComputedStyle(document.documentElement).backgroundColor
    expect(night).not.toBe(day)
    expect(rgb(meta.content)).toBe(night)
  })
})
