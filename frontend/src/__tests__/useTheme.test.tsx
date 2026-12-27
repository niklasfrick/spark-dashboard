import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeSwitch } from '@/components/ThemeSwitch'
import { useTheme } from '@/hooks/useTheme'
import { storedSetting } from '@/lib/storedSetting'

let systemIsDark: boolean
let systemChanged: () => void

beforeEach(() => {
  systemIsDark = false
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return systemIsDark
    },
    addEventListener: (_: string, listener: () => void) => (systemChanged = listener),
    removeEventListener: () => {},
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const shown = () => document.documentElement.dataset.theme

describe('the theme', () => {
  it('follows the system, live, until one is picked', () => {
    renderHook(() => useTheme())
    expect(shown()).toBe('day')

    act(() => {
      systemIsDark = true
      systemChanged()
    })
    expect(shown()).toBe('night')
  })

  it('keeps the picked theme when the system changes, and for the next session', async () => {
    render(<ThemeSwitch />)
    await userEvent.click(screen.getByRole('button', { name: 'Night theme' }))
    expect(shown()).toBe('night')

    await userEvent.click(screen.getByRole('button', { name: 'Day theme' }))
    act(() => {
      systemIsDark = true
      systemChanged()
    })
    expect(shown()).toBe('day')
    expect(window.localStorage.getItem('spark-dashboard:theme')).toBe('day')
  })
})

describe('a stored setting', () => {
  it('holds for the session where storage refuses it', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const setting = storedSetting('spark-dashboard:test', (raw) => raw ?? 'none', String)
    const listener = vi.fn()
    setting.subscribe(listener)

    setting.choose('kept')

    expect(setting.read()).toBe('kept')
    expect(listener).toHaveBeenCalled()
  })
})
