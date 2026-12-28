import { useState, type ReactNode } from 'react'
import { engineIconPath } from '@/lib/format'
import type { ProviderLogo } from '@/lib/providerLogo'
import { cn } from '@/lib/utils'
import type { EngineType } from '@/types/metrics'

/**
 * A provider's picture, in its own colours. On white in both themes, since many
 * are dark lines on nothing.
 *
 * Without one, or with one that fails to load, `fallback` stands in its place,
 * and otherwise nothing: an operator never sees a broken image.
 */
export function ProviderMark({
  logo,
  fallback = null,
  className = 'size-4',
}: {
  logo: ProviderLogo | null | undefined
  fallback?: ReactNode
  className?: string
}) {
  const [seen, setSeen] = useState<{ url: string; whole: boolean } | null>(null)
  const whole = seen?.url === logo?.url ? seen?.whole : undefined
  if (!logo || whole === false) return fallback
  return (
    <img
      src={logo.url}
      alt={logo.alt}
      referrerPolicy="no-referrer"
      // The ground comes with the picture, not as an empty tile before it.
      className={cn('shrink-0 rounded-sm object-cover', whole && 'provider-ground', className)}
      onLoad={() => setSeen({ url: logo.url, whole: true })}
      onError={() => setSeen({ url: logo.url, whole: false })}
    />
  )
}

/** An engine's own icon, without the empty edge its file has, a twelfth of it on
 *  each side. */
export function EngineMark({ type, className = 'size-4' }: { type: EngineType; className?: string }) {
  return <img src={engineIconPath(type)} alt="" className={cn('shrink-0 scale-120', className)} />
}
