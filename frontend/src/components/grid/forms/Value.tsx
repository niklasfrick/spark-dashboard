import { useConnectionLost } from '@/hooks/useConnectionLost'
import type { LimitState } from '@/lib/dashboard/limits'
import type { SeriesReading } from '@/lib/dashboard/readings'
import { NOT_REPORTED } from '@/lib/format'
import { cn } from '@/lib/utils'
import { WARN_EDGE, readingText } from './figure'

interface ValueProps {
  reading: SeriesReading
  /** The digits, in px. The unit follows from it. */
  size: number
  unitShare?: number
  /** The state its plate shows. Null in range, and on a header that is a plate
   *  itself. */
  level?: LimitState['level'] | null
  /** The room of the widest unit in a column of values, in px, so that their
   *  digits line up. */
  unitWidth?: number
  /** The unit is left to a screen reader, where the box has no room for it. */
  unitless?: boolean
  /** The unit under the number instead of after it, as inside a gauge. */
  stacked?: boolean
  /** It stands on a filled ground and takes its ink from there. */
  inherit?: boolean
}

/**
 * A value as every part of a panel writes it, on the plate of its state. It
 * goes quiet with the connection, when nothing is known about now.
 */
export function Value({
  reading,
  size,
  unitShare = 0.36,
  level = null,
  unitWidth = 0,
  unitless = false,
  stacked = false,
  inherit = false,
}: ValueProps) {
  const lost = useConnectionLost()
  const { value, unit } = readingText(reading)
  if (reading.now.state !== 'value') {
    return (
      // As high as the value would be, so that nothing moves when there is one.
      <span className="flex items-center" style={{ height: size }}>
        <Words inherit={inherit}>{value}</Words>
      </span>
    )
  }

  // Nunito Sans sits high in its line box. This centres the figure on its plate.
  const shift = { position: 'relative', top: stacked ? 0 : size * 0.025 } as const
  return (
    <p
      data-state={level ?? undefined}
      className={cn(
        'flex rounded-sm leading-none whitespace-nowrap transition-colors duration-200 ease-out motion-reduce:transition-none',
        stacked ? 'flex-col items-center gap-0.5' : 'w-fit items-baseline gap-[5px]',
        level === 'warning' && `bg-warn text-on-warn ${WARN_EDGE}`,
        level === 'critical' && 'bg-crit text-on-crit',
        level &&
          (stacked
            ? 'px-2 pt-1.5 pb-[5px]'
            : size < 20
              ? // Its row in a table is no higher than this.
                '-my-[2px] px-[7px] py-[2px]'
              : '-my-[3px] px-[7px] py-[3px]'),
      )}
    >
      <b
        className={cn('tracking-[-0.01em]', lost && 'font-normal text-ink-2')}
        style={{ ...shift, fontSize: size }}
      >
        {value}
      </b>
      {(unit || unitWidth > 0) && (
        <span
          className={cn(
            unitless ? 'sr-only' : 'text-left',
            !level && !inherit && 'text-ink-2',
          )}
          style={{
            ...shift,
            fontSize: Math.max(12, Math.round(size * unitShare)),
            minWidth: unitWidth || undefined,
          }}
        >
          {unit}
        </span>
      )}
    </p>
  )
}

export function NotReported() {
  return <Words>{NOT_REPORTED}</Words>
}

/** What stands in place of a value: words, never a dash or a zero (ADR-0004).
 *  One line of them: the "now" of "no reading now" wraps out of sight where the
 *  room is that of a short value. */
export function Words({ inherit = false, children }: { inherit?: boolean; children: string }) {
  return (
    <span
      className={cn(
        'block h-4 overflow-hidden text-xs first-letter:uppercase',
        children === NOT_REPORTED ? 'whitespace-nowrap' : 'whitespace-normal',
        !inherit && 'text-ink-2',
      )}
    >
      {children}
    </span>
  )
}
