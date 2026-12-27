import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react'
import type { ElementSize } from '@/hooks/useElementSize'
import { useLiveMotion } from '@/hooks/useLiveMotion'
import { AxisEndContext } from './frame'
import type { PlotBox } from './layout'
import { releaseReadingLine } from './readingLine'
import { ReadingHandle, ReadingMarks, type Reader } from './ReadingMarks'
import { useTimeAxis, type TimeSpan } from './useTimeAxis'

/** What every arrangement of a trend is given. */
export interface PlotProps {
  label: string
  size: ElementSize
  span: TimeSpan
}

/**
 * What every time chart stands in: a picture moved along the clock, and the
 * reading line over it. `plot` is the part of the box that is time; `children`
 * draw on it, in the terms `useTimeAxis` moves them by.
 */
export function TimePlot({
  label,
  size,
  span,
  plot,
  readers,
  style,
  children,
}: PlotProps & {
  plot: PlotBox
  readers: readonly Reader[]
  /** The colors of what is drawn: `paintStyle` or `heatStyle`. */
  style?: CSSProperties
  children: ReactNode
}) {
  const chart = useId()
  const svg = useRef<SVGSVGElement>(null)
  const axis = useTimeAxis(svg, span, plot)
  // While the page is edited a drag moves panels, not the line.
  const live = useLiveMotion()
  const reading = { chart, axis, plot, domain: span.domain, readers }
  useEffect(() => () => releaseReadingLine(chart), [chart])

  return (
    <>
      <svg
        ref={svg}
        role="img"
        aria-label={label}
        width={size.width}
        height={size.height}
        fill="none"
        className="absolute inset-0 overflow-visible"
        style={style}
      >
        <AxisEndContext value={axis.end}>{children}</AxisEndContext>
        <ReadingMarks {...reading} />
      </svg>
      {live && <ReadingHandle {...reading} label={label} />}
    </>
  )
}
