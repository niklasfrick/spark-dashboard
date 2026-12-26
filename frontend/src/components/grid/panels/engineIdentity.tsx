import type { ProviderLogo } from '@/lib/providerLogo'
import { cn } from '@/lib/utils'

/**
 * A provider's or an engine's picture, in grey: a brand is not a state, and
 * only a state has a colour here.
 *
 * One that fails to load hides itself rather than leaving a broken image, so an
 * operator sees the name alone, not a gap.
 */
export function ProviderMark({ logo, large = false }: { logo: ProviderLogo; large?: boolean }) {
  return (
    <img
      src={logo.url}
      alt={logo.alt}
      referrerPolicy="no-referrer"
      className={cn('shrink-0 rounded-[2px] object-cover grayscale', large ? 'size-8' : 'size-4')}
      onError={(event) => {
        event.currentTarget.style.display = 'none'
      }}
    />
  )
}
