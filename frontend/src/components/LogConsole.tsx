import { ArrowDown, Pause, Play, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { LINE_LIMIT, type LogStream } from '@/lib/logStreamStore'
import { cn } from '@/lib/utils'
import { textWidth } from './charts/labels'
import { usePanelSize } from './grid/panelFrame'
import { isShort, panelDensity } from './grid/panels/mode'
import { PanelNotice } from './grid/panels/PanelNotice'
import { Button, TextInput } from './ui/controls'

/** From this panel width what a filter brings up stands on its line, and from
 *  this one it includes how many lines match. */
const ONE_LINE_PX = 410
const COUNT_FROM_PX = 240

/**
 * The log console itself: the filter, holding the view still, and following the
 * newest line, over whatever stream it is handed.
 *
 * It is deliberately free of any connection logic. The socket belongs to
 * `LogStreamStore`, shared per engine endpoint, so two consoles on one engine
 * cost one connection and can still be filtered and paused independently:
 * filtering and pausing are viewport state, not stream state.
 *
 * Fills its container, with only the lines scrolling. A small panel is all
 * lines. An error is bold, not red: it is something that was logged, which may
 * be hours ago, and red says that a limit is exceeded now.
 */
export function LogConsole({ stream }: { stream: LogStream }) {
  const { status, lines } = stream
  const [following, setFollowing] = useState(true)
  const [paused, setPaused] = useState(false)
  const [filter, setFilter] = useState('')
  const [excluding, setExcluding] = useState(false)
  const filterRef = useRef<HTMLInputElement>(null)
  const linesRef = useRef<HTMLDivElement>(null)
  const size = usePanelSize()
  const small = panelDensity(size) === 'small'
  const narrow = size.width > 0 && size.width < ONE_LINE_PX

  // It must jump rather than scroll smoothly. Animated, every appended line
  // moves toward the bottom, and the scroll events on the way read as "not at
  // the bottom".
  const toNewest = () => {
    if (linesRef.current) linesRef.current.scrollTop = linesRef.current.scrollHeight
  }

  useEffect(() => {
    if (following && !paused) toNewest()
  }, [lines, following, paused])

  const shown = useMemo(() => {
    const wanted = filter.trim().toLowerCase()
    return wanted ? lines.filter((line) => line.toLowerCase().includes(wanted) !== excluding) : lines
  }, [lines, filter, excluding])

  // Two lines of controls in a short panel leave the log little.
  const tight = small || (narrow && filter !== '' && isShort(size.height))

  if (lines.length === 0) return <EmptyStream status={status} />

  return (
    <div
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'f') {
          event.preventDefault()
          filterRef.current?.focus()
        }
      }}
      className={cn('flex h-full min-h-0 min-w-0 flex-col', tight ? 'gap-1' : 'gap-2')}
    >
      {!small && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="relative min-w-0 flex-1">
            <Search aria-hidden className="pointer-events-none absolute inset-y-0 left-2 my-auto" />
            <TextInput
              ref={filterRef}
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              aria-label="Filter lines"
              placeholder={`${excluding ? 'Hide' : 'Filter'}${size.width > 0 && size.width < COUNT_FROM_PX ? '' : ' lines'}`}
              className="pl-7"
            />
          </span>
          {filter && (
            <div className={cn('flex items-center gap-2', narrow && 'order-last basis-full')}>
              <Button aria-pressed={excluding} onClick={() => setExcluding(!excluding)}>
                {excluding ? 'Show matches' : 'Hide matches'}
              </Button>
              {(size.width === 0 || size.width >= COUNT_FROM_PX) && (
                <span
                  className="text-right text-xs whitespace-nowrap text-ink-2 tabular-nums"
                  // Of the longest from the start, or the filter shrinks as lines come in.
                  style={{ minWidth: Math.ceil(textWidth(`${LINE_LIMIT} of ${LINE_LIMIT}`)) }}
                >
                  {shown.length} of {lines.length}
                </span>
              )}
            </div>
          )}
          {!following && !paused && (
            <Button
              kind="quiet"
              square
              aria-label="Go to the newest line"
              title="Go to the newest line"
              onClick={() => {
                setFollowing(true)
                toNewest()
              }}
            >
              <ArrowDown aria-hidden />
            </Button>
          )}
          <Button
            kind="quiet"
            square
            aria-label={paused ? 'Resume' : 'Pause'}
            title={paused ? 'Resume at the newest line' : 'Hold the lines still'}
            onClick={() => {
              setPaused(!paused)
              if (paused) setFollowing(true)
            }}
          >
            {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
          </Button>
        </div>
      )}

      {(status === 'reconnecting' || paused) && (
        <p role="status" className="shrink-0 text-xs text-ink-2">
          {status !== 'reconnecting'
            ? 'Paused.'
            : small
              ? 'Reconnecting.'
              : 'The log stream was lost. Reconnecting.'}
        </p>
      )}

      <div className={cn('min-h-0 flex-1 rounded-sm bg-plot px-2', tight ? 'py-[3px]' : 'py-1.5')}>
        <div
          ref={linesRef}
          role="group"
          aria-label="Log lines"
          tabIndex={0}
          onScroll={({ currentTarget: at }) =>
            setFollowing(at.scrollHeight - at.scrollTop - at.clientHeight < 50)
          }
          className="max-h-full overflow-y-auto text-xs"
          // A line is 16 px high, and none is cut in half. A browser without
          // round() keeps the class.
          style={{ maxHeight: 'round(down, 100%, 16px)' }}
        >
          {shown.length === 0 && (
            <p className="wrap-anywhere text-ink-2">No line has “{filter}” in it.</p>
          )}
          {shown.map((line, index) => (
            <div
              key={index}
              className={cn('break-words whitespace-pre-wrap', /error|traceback/i.test(line) && 'font-bold')}
            >
              {line}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * What a console with no lines says. `unavailable` is a choice made when the
 * server was started: the backend registers `/ws/logs` only with the flag, so
 * nothing is broken and there is nothing to retry.
 */
function EmptyStream({ status }: { status: LogStream['status'] }) {
  switch (status) {
    case 'connected':
      return <PanelNotice state="No lines yet">The engine has not logged anything.</PanelNotice>
    case 'connecting':
      return <PanelNotice state="Connecting" />
    case 'reconnecting':
      return <PanelNotice state="Stream lost">Reconnecting to the engine’s log.</PanelNotice>
    case 'unavailable':
      return (
        <PanelNotice state="Logs off">
          Restart the dashboard with <code>--enable-log-viewer</code>, or with{' '}
          <code>SPARK_DASHBOARD_ENABLE_LOG_VIEWER=1</code>.
        </PanelNotice>
      )
  }
}
