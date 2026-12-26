import { Moon, Sun } from 'lucide-react'
import { useTheme } from '@/hooks/useTheme'
import { IconOrRow } from './ui/controls'

/** Day or Night. It names the theme it switches to. */
export function ThemeSwitch() {
  const [theme, setTheme] = useTheme()
  const [other, label, Icon] =
    theme === 'day' ? (['night', 'Night theme', Moon] as const) : (['day', 'Day theme', Sun] as const)

  return (
    <IconOrRow label={label} onClick={() => setTheme(other)}>
      <Icon aria-hidden />
    </IconOrRow>
  )
}
