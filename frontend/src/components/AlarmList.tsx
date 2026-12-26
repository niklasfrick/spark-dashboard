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
  /** The endpoint to turn the page to, for a panel that shows several engines
   *  in turn. */
  engine?: string
}

/** What the row never gives up beside the page tabs, in px: the button that
 *  counts the alarms, or a lone alarm, whose label is cut short past this. */
const COUNT_PX = 132
const ALONE_PX = 240
/** On a phone each alarm takes a line, and the panels have to stay in view. */
const PHONE_LINES = 2

/**
 * Every value outside its limits, worst first, each a button that goes to its
 * panel. What the header has no room for is behind a button that counts it: the
 * tabs beside it say where the operator is, so the alarms fold before they do.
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
  onJump: (alarm: Alarm) => void
}) {
  const phone = useMediaQuery(PHONE)
  const [boxRef, box] = useElementSize<HTMLDivElement>()
  const [rowRef, widths, natural] = useNaturalWidths(alarms)

  const worstFirst = [
    ...alarms.filter(({ level }) => level === 'critical'),
    ...alarms.filter(({ level }) => level === 'warning'),
  ]
  const indices = worstFirst.map((_, index) => index)
  const { visible, overflow } = phone
    ? {
        visible: indices.slice(0, PHONE_LINES),
        overflow: indices.slice(PHONE_LINES),
      }
    : fitRow(
        indices.map((index) => widths[index] ?? 0),
        0,
        box.width,
      )
  const hidden = overflow.map((index) => worstFirst[index])

  return (
    <div
      ref={boxRef}
      style={{
        gap: ROW_GAP,
        flex: alarms.length > 0 && natural > 0 ? `0 1000000 ${natural}px` : '0 0 auto',
        minWidth: Math.min(natural, alarms.length > 1 ? COUNT_PX : ALONE_PX),
      }}
      className="relative flex phone:w-full phone:flex-wrap"
    >
      <p role="status" className={alarms.length > 0 ? 'sr-only' : 'text-ink-2 phone:px-3 phone:py-1'}>
        {alarms.length > 0
          ? worstFirst.map(({ level, label }) => `${label} ${level}.`).join(' ')
          : 'No limit exceeded'}
      </p>

      {!phone && (
        <div ref={rowRef} aria-hidden style={NATURAL_ROW}>
          {worstFirst.map((alarm) => (
            <span key={alarm.id} className={cn(plate(alarm.level), 'shrink-0')}>
              <AlarmText alarm={alarm} />
            </span>
          ))}
        </div>
      )}

      {visible.map((index) => (
        <AlarmButton
          key={worstFirst[index].id}
          alarm={worstFirst[index]}
          onJump={onJump}
          // The first has a line to itself, the second what the count leaves.
          className={index === 0 ? 'phone:w-full' : 'phone:flex-1'}
        />
      ))}

      {hidden.length > 0 && (
        <Popover
          label="More values outside their limits"
          width={300}
          menu
          trigger={(props) => (
            <button
              type="button"
              {...props}
              className={cn(plate(hidden[0].level), 'shrink-0 cursor-pointer')}
            >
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
                  onJump={(chosen) => {
                    close()
                    onJump(chosen)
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

function AlarmButton({
  alarm,
  onJump,
  className,
}: {
  alarm: Alarm
  onJump: (alarm: Alarm) => void
  className?: string
}) {
  return (
    <button
      type="button"
      title={`Go to ${alarm.label}`}
      onClick={() => onJump(alarm)}
      className={cn(plate(alarm.level), 'min-w-0 cursor-pointer', className)}
    >
      <AlarmText alarm={alarm} />
    </button>
  )
}

function AlarmText({ alarm }: { alarm: Alarm }) {
  return (
    <>
      <StateIcon level={alarm.level} />
      <span className="truncate">{alarm.label} </span>
      <span className="shrink-0">{alarm.value}</span>
    </>
  )
}

function plate(level: Alarm['level']): string {
  return cn(
    'flex h-7 items-center gap-1.5 rounded-sm px-2 whitespace-nowrap hover:outline-2 phone:h-11 phone:px-3',
    level === 'critical' ? 'plate-crit' : 'plate-warn',
  )
}
