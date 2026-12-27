import { afterEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeSwitch } from '@/components/ThemeSwitch'
import { usePageColors } from '@/hooks/useColors'
import type { DashboardColors } from '@/lib/dashboard/colors'
import { DASHBOARD_SCHEMA_VERSION } from '@/lib/dashboard/schema'
import { DEFAULT_PRESET } from '@/lib/color/presets'
import { resolveTheme } from '@/lib/color/resolve'
import '@/index.css'

const meta = document.createElement('meta')
meta.name = 'theme-color'

afterEach(() => meta.remove())

/** `#0F1214` as the browser reports it. */
function rgb(hex: string): string {
  const channels = hex.match(/\w\w/g)!.map((pair) => parseInt(pair, 16))
  return `rgb(${channels.join(', ')})`
}

function Page({ colors }: { colors?: DashboardColors }) {
  usePageColors({ version: DASHBOARD_SCHEMA_VERSION, colors, pages: [] })
  return <ThemeSwitch />
}

describe('the stylesheet', () => {
  it.each(['day', 'night'] as const)('has the default preset, by %s', (theme) => {
    // Out of step: `npm run colors` writes it from presets.json.
    document.documentElement.dataset.theme = theme
    const style = getComputedStyle(document.documentElement)
    for (const [token, color] of Object.entries(resolveTheme(undefined, theme).tokens)) {
      expect(style.getPropertyValue(`--${token}`), token).toBe(color)
    }
  })
})

describe('the browser chrome', () => {
  it.each([
    ['the default colors', undefined],
    ['a ground of its own', { preset: DEFAULT_PRESET, ground: '#0000FF' }],
  ] as const)('is the page color on screen in both themes, with %s', async (_, colors) => {
    document.head.append(meta)
    window.localStorage.setItem('spark-dashboard:theme', 'day')
    render(<Page colors={colors} />)

    const day = getComputedStyle(document.documentElement).backgroundColor
    expect(rgb(meta.content)).toBe(day)

    await userEvent.click(screen.getByRole('button', { name: 'Night theme' }))
    const night = getComputedStyle(document.documentElement).backgroundColor
    expect(night).not.toBe(day)
    expect(rgb(meta.content)).toBe(night)
  })
})
