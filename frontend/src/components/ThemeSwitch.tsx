import { Moon, Sun } from 'lucide-react'
import { useTheme } from '@/hooks/useTheme'

/** Day or Night. It names the theme it switches to. */
export function ThemeSwitch() {
  const [theme, setTheme] = useTheme()
  const [other, label, Icon] =
    theme === 'day' ? (['night', 'Night theme', Moon] as const) : (['day', 'Day theme', Sun] as const)

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => setTheme(other)}
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm hover:bg-hover active:bg-press"
    >
      <Icon aria-hidden />
    </button>
  )
}
