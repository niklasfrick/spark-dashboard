import { cn } from '@/lib/utils'

/**
 * The logo in the color of the text round it: a trace that ends in a spark. It
 * says nothing of its own, because the name stands beside it.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 4 57 57"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="7"
      aria-hidden="true"
      className={cn('shrink-0', className)}
    >
      <path d="M0 51H9L17 37L25 51L49 9M33 9L49 37M25 23H57" />
    </svg>
  )
}
