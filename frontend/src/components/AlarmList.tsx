import { ChevronDown } from 'lucide-react'
import { fitRow, ROW_GAP } from '@/lib/fitRow'
import { useElementSize } from '@/hooks/useElementSize'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { NATURAL_ROW, useNaturalWidths } from '@/hooks/useNaturalWidths'
import type { LimitState } from '@/lib/dashboard/limits'
import { cn } from '@/lib/utils'
import { PHONE } from './grid/breakpoint'
import { Popover } from './ui/Popover'
import { StateIcon } from './ui/StateIcon'

export interface Alarm {
  /** Tells it from the panel's other alarms. */
  id: string
  panelId: string
  level: LimitState['level']
  /** What is outside: the panel's title, or one of its series. */
  label: string
  /** The value with its unit: "92 %". */
  value: string
}

/**
 * Every value outside its limits, worst first, each a button that goes to its
 * panel. What the header has no room for is behind a button that counts it. A
 * phone has room for all of them, one under the other.
 *
 * A screen reader hears a value leave or enter its limits. It does not hear
 * every new reading of one that is already outside, so the live region holds no
 * values.
 */
export function AlarmList({
  alarms,
  onJump,
}: {
  alarms: readonly Alarm[]
  onJump: (panelId: string) => void
}) {
  const phone = useMediaQuery(PHONE)
  const [boxRef, box] = useElementSize<HTMLDivElement>()
  const [rowRef, widths, natural] = useNaturalWidths(alarms)

  const worstFirst = [
    ...alarms.filter(({ level }) => level === 'critical'),
    ...alarms.filter(({ level }) => level === 'warning'),
  ]
  const { visible, overflow } = phone
    ? { visible: worstFirst.map((_, index) => index), overflow: [] }
    : fitRow(
        worstFirst.map((_, index) => widths[index] ?? 0),
        0,
        box.width,
      )
  const hidden = overflow.map((index) => worstFirst[index])

  return (
    <div
      ref={boxRef}
      style={{ gap: ROW_GAP, flex: `0 1 ${natural > 0 ? `${natural}px` : 'auto'}` }}
      className="relative flex min-w-0 phone:w-full phone:flex-col"
    >
      <p role="status" className={alarms.length > 0 ? 'sr-only' : 'text-ink-2 phone:px-3 phone:py-1'}>
        {alarms.length > 0
          ? worstFirst.map(({ level, label }) => `${label} ${level}.`).join(' ')
          : 'No limit exceeded'}
      </p>

      {!phone && (
        <div ref={rowRef} aria-hidden style={NATURAL_ROW}>
          {worstFirst.map((alarm) => (
            <span key={alarm.id} className={plate(alarm.level)}>
              <AlarmText alarm={alarm} />
            </span>
          ))}
        </div>
      )}

      {visible.map((index) => (
        <AlarmButton key={worstFirst[index].id} alarm={worstFirst[index]} onJump={onJump} />
      ))}

      {hidden.length > 0 && (
        <Popover
          label="More values outside their limits"
          width={300}
          menu
          trigger={(props) => (
            <button type="button" {...props} className={cn(plate(hidden[0].level), 'cursor-pointer')}>
              <StateIcon level={hidden[0].level} />
              {visible.length > 0 ? `${hidden.length} more` : `${hidden.length} alarms`}
              <ChevronDown aria-hidden />
            </button>
          )}
        >
          {(close) => (
            <div className="flex flex-col gap-1">
              {hidden.map((alarm) => (
                <AlarmButton
                  key={alarm.id}
                  alarm={alarm}
                  onJump={(panelId) => {
                    close()
                    onJump(panelId)
                  }}
                />
              ))}
            </div>
          )}
        </Popover>
      )}
    </div>
  )
}

function AlarmButton({ alarm, onJump }: { alarm: Alarm; onJump: (panelId: string) => void }) {
  return (
    <button
      type="button"
      title={`Go to ${alarm.label}`}
      onClick={() => onJump(alarm.panelId)}
      className={cn(plate(alarm.level), 'cursor-pointer')}
    >
      <AlarmText alarm={alarm} />
    </button>
  )
}

function AlarmText({ alarm }: { alarm: Alarm }) {
  return (
    <>
      <StateIcon level={alarm.level} />
      {alarm.label} {alarm.value}
    </>
  )
}

function plate(level: Alarm['level']): string {
  return cn(
    'flex h-7 shrink-0 items-center gap-1.5 rounded-sm px-2 whitespace-nowrap hover:outline-2 phone:h-11 phone:px-3',
    level === 'critical' ? 'plate-crit' : 'plate-warn',
  )
}
