import { useId } from 'react'
import { useColors } from '@/hooks/useColors'
import { useTravelTime } from '@/hooks/useMetricsStore'
import { usePaint } from '@/hooks/usePaint'
import { paintStyle, type Paint } from '@/lib/color/resolve'
import { snap } from './frame'
import { Glide } from './Glide'
import { textWidth } from './labels'
import { namesLimits, plotLayout, type PlotBox } from './layout'
import { highest, honestLine, pileUp, sliceLength, type Run } from './line'
import { ClockMarks, Excess, Ground, LimitLines, Line, OnScale, OnTime, Pointer, ScaleNumbers } from './marks'
import { acrossOf, betweenPath } from './paths'
import { readingAt } from './readout'
import { labelsWidth, on, scaleOf, yOf, type YOf } from './scale'
import type { Plotted } from './SeriesPlot'
import { TimePlot, type PlotProps } from './TimePlot'
import { useExcursion } from './useExcursion'
import { settledSpan } from './useTimeAxis'

/** The ground left between two parts. */
const PART_GAP_PX = 2

/**
 * Parts of one whole, the first at the bottom. The headline, which is what the
 * lower parts add up to, or else the bottom part, has a line on its edge, the
 * limits and the pointer. The headline's is ink: it lies on the parts, and no
 * color stands out from all of them.
 */
export function StackPlot({
  parts,
  headline,
  whole,
  size,
  span: asked,
  label,
}: PlotProps & {
  parts: readonly Plotted[]
  headline: Plotted | null
  whole: number | null
}) {
  const clip = useId()
  const paintOf = usePaint()
  const { ink } = useColors().theme.tokens
  const reported = parts.filter(({ reading }) => reading.history !== null)
  const piled = pileUp(reported.map(({ data }) => data))
  const { reading: judged, data: edge } = headline ?? {
    reading: (reported[0] ?? parts[0]).reading,
    data: piled[0] ?? [],
  }
  const { limits } = judged

  const traits = { unit: judged.unit, max: whole, limits }
  // The headline is written in the unit of the whole, and parts in their own.
  const apart = headline === null
  const scale = scaleOf(highest(piled.at(-1) ?? [], asked.domain[0])?.value ?? 0, traits, apart)
  const named = namesLimits(size)
  const { plot, numbers, clock } = plotLayout(size, labelsWidth(traits, { named, apart }))
  const span = settledSpan(asked, plot, piled[0] ?? [])
  const { domain } = span
  const across = acrossOf(domain, plot.right - plot.left)
  const y = yOf(scale.top, plot.height)
  const lineOf = (data: Plotted['data']) => honestLine(data, 0, sliceLength(across.pxPerMs))

  // Each part as the stretch between the top of the ones below it and its own.
  // They share their times, so their runs and slices line up.
  const tops = piled.map(lineOf)
  const bodies = tops.map((runs, n) =>
    runs.map((run, r) =>
      run.map((v, i) => ({ ...v, hi: v.value, lo: n === 0 ? 0 : tops[n - 1][r][i].value })),
    ),
  )
  const { value, state, since } = useExcursion(judged, edge)
  const edgeLine = lineOf(edge)
  const paints = reported.map(({ reading }) => paintOf(reading.color))
  const judgedPaint = paintOf(judged.color)

  return (
    <TimePlot
      label={label}
      size={size}
      span={span}
      plot={plot}
      style={paintStyle(judgedPaint)}
      readers={[
        {
          top: 0,
          height: plot.height,
          data: piled[0] ?? [],
          read: (t) =>
            reported.flatMap(({ reading, data }, n) => {
              const own = readingAt(data, t)
              const top = readingAt(piled[n], t)
              if (!own || !top) return []
              return [{ label: reading.label, value: own.value, unit: reading.unit, y: y(top.value) }]
            }),
        },
      ]}
    >
      <Ground plot={plot} y={y} scale={scale} limits={limits} half={numbers} />
      <OnTime clip={clip} plot={plot} scale={scale}>
        {bodies.map((runs, n) => (
          <path
            key={reported[n].reading.id}
            d={betweenPath(
              runs,
              across,
              ({ hi }) => y(hi),
              ({ hi, lo }) => Math.max(y(hi), y(lo) - (n === 0 ? 0 : PART_GAP_PX)),
            )}
            className="fill-(--part)"
            style={paintStyle(paints[n])}
          />
        ))}
        <g style={paintStyle(headline ? { ...judgedPaint, color: ink } : judgedPaint)}>
          <Line runs={edgeLine} across={across} y={y}>
            {limits && (
              <g style={paintStyle(judgedPaint)}>
                <Excess runs={edgeLine} across={across} y={y} limits={limits} since={since} />
              </g>
            )}
          </Line>
        </g>
      </OnTime>
      {limits && (
        <OnScale scale={scale} height={plot.height}>
          <LimitLines left={plot.left} right={plot.right} y={y} limits={limits} />
        </OnScale>
      )}
      {numbers && (
        <>
          <PartNames parts={reported} paints={paints} bodies={bodies} plot={plot} y={y} domain={domain} />
          <ScaleNumbers plot={plot} y={y} scale={scale} named={named} />
        </>
      )}
      {value !== null && (
        <Pointer
          plot={plot}
          line={on(y, edgeLine.length > 0 ? edgeLine.flat() : [{ t: 0, value }])}
          state={state}
        />
      )}
      {clock && <ClockMarks domain={domain} plot={plot} y={plot.height} />}
    </TimePlot>
  )
}

const NAME_LEFT_PX = 8
/** What a name needs of its part's height. */
const NAME_HEIGHT_PX = 18

/** Each part's name on the part itself, at the left, where it is high enough
 *  along the whole name. */
function PartNames({
  parts,
  paints,
  bodies,
  plot,
  y,
  domain: [start, end],
}: {
  parts: readonly Plotted[]
  paints: readonly Paint[]
  bodies: readonly Run[][]
  plot: PlotBox
  y: YOf
  domain: [number, number]
}) {
  const pxPerMs = (plot.right - plot.left) / (end - start)
  const ms = useTravelTime()
  return parts.map(({ reading: { id, label } }, n) => {
    const reach = start + (NAME_LEFT_PX + textWidth(label, true)) / pxPerMs
    const behind = bodies[n].flat().filter(({ t }) => t >= start && t <= reach)
    if (behind.length === 0) return null
    const top = Math.max(...behind.map(({ hi }) => y(hi)))
    const bottom = Math.min(...behind.map(({ lo }) => y(lo)))
    if (bottom - top < NAME_HEIGHT_PX) return null
    return (
      <Glide
        key={`${id} ${plot.height}`}
        to={[(top + bottom) / 2 + 4]}
        ms={ms}
        place={(y) => `translate(${NAME_LEFT_PX}px,${snap(y)}px)`}
      >
        <text style={paintStyle(paints[n])} className="fill-(--on-part) text-xs font-bold">
          {label}
        </text>
      </Glide>
    )
  })
}
