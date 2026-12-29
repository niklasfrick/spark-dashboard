import { useLayoutEffect, useMemo, useRef } from 'react'
import { useColors } from '@/hooks/useColors'
import { useConnectionLost } from '@/hooks/useConnectionLost'
import { useElementSize } from '@/hooks/useElementSize'
import { useLiveMotion } from '@/hooks/useLiveMotion'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import { mix, type Hex } from '@/lib/color/oklch'
import { heatRamp, type ResolvedTheme } from '@/lib/color/resolve'
import { ExpertField, honeycomb, type Honeycomb } from '@/lib/expertActivity'
import type { ExpertActivity } from '@/types/metrics'

/** The least between two frames: every other one of a 60 Hz screen, which is
 *  enough for what only heats and cools. */
const FRAME_MS = 22
/** After a pause the map goes on from where it was, and not in one leap. */
const LONGEST_STEP_MS = 100
/** More pixels than this to a px are not seen. */
const DENSITY_MAX = 3
const TONES = 48
/** How far a resting cell stands out from the panel's ground, of the way to the
 *  first step of a heatmap. */
const REST_SHARE = 0.55

/**
 * A mixture-of-experts model's experts as a honeycomb that lights up with their
 * use, on a canvas: some hundred cells change with every frame, which as
 * elements would each be styled and painted on their own.
 */
export function ExpertMap({
  activity,
  color,
  label,
}: {
  activity: ExpertActivity
  color: Hex
  label: string
}) {
  const [boxRef, { width, height }] = useElementSize<HTMLDivElement>()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const field = useRef<ExpertField>(null)
  const drawnAt = useRef<number>(null)
  const { theme } = useColors()
  const tones = useMemo(() => tonesOf(theme, color), [theme, color])
  const cells = activity.routed.length
  const comb = useMemo(() => honeycomb(cells, width, height), [cells, width, height])
  const live = useLiveMotion()
  const reduced = usePrefersReducedMotion()
  const lost = useConnectionLost()
  const moving = live && !reduced && !lost
  const density = Math.min(DENSITY_MAX, window.devicePixelRatio || 1)

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !comb) return
    const context = canvas.getContext('2d')
    if (!context) return
    const [across, down] = [Math.round(width * density), Math.round(height * density)]
    if (canvas.width !== across) canvas.width = across
    if (canvas.height !== down) canvas.height = down
    context.setTransform(density, 0, 0, density, 0, 0)

    // A map that comes up is at its values: only a change to it moves.
    const isNew = field.current?.cells !== cells
    const map = isNew ? new ExpertField(cells) : field.current!
    field.current = map
    map.aim(activity)
    if (isNew) map.settle()
    const paint = () => {
      context.clearRect(0, 0, width, height)
      draw(context, comb, map, tones)
    }
    if (!moving) {
      map.settle()
      paint()
      return
    }

    paint()
    let frame = requestAnimationFrame(function step(now) {
      const passed = now - (drawnAt.current ?? now)
      if (drawnAt.current !== null && passed < FRAME_MS) {
        frame = requestAnimationFrame(step)
        return
      }
      const goesOn = map.advance(Math.min(LONGEST_STEP_MS, passed) / 1000)
      paint()
      drawnAt.current = goesOn ? now : null
      if (goesOn) frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [activity, cells, comb, width, height, density, tones, moving])

  return (
    <div ref={boxRef} className="relative h-full min-h-0 min-w-0" style={{ height: '100%' }}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={label}
        className="absolute inset-0 size-full"
      />
    </div>
  )
}

/** From a resting cell to the brightest: the first step of a heatmap, then the
 *  color itself, then the heatmap's last step. */
function tonesOf(theme: ResolvedTheme, color: Hex): Hex[] {
  const ramp = heatRamp(theme, color)
  const [least, most] = [ramp[0].color, ramp[ramp.length - 1].color]
  const stops = [mix(theme.tokens.panel, least, REST_SHARE), least, color, most]
  return Array.from({ length: TONES }, (_, i) => {
    const at = (i / (TONES - 1)) * (stops.length - 1)
    const from = Math.min(stops.length - 2, Math.floor(at))
    return mix(stops[from], stops[from + 1], at - from)
  })
}

const CORNERS = Array.from({ length: 6 }, (_, i) => {
  const angle = (Math.PI / 3) * i
  return [Math.sin(angle), -Math.cos(angle)] as const
})

function hexagon(context: CanvasRenderingContext2D, [x, y]: readonly [number, number], radius: number) {
  CORNERS.forEach(([right, down], i) => {
    if (i === 0) context.moveTo(x + right * radius, y + down * radius)
    else context.lineTo(x + right * radius, y + down * radius)
  })
  context.closePath()
}

/** All cells of one tone are one shape, so the map takes as many fills as it
 *  has tones and not as many as it has cells. */
function draw(
  context: CanvasRenderingContext2D,
  { radius, centers }: Honeycomb,
  map: ExpertField,
  tones: readonly Hex[],
): void {
  const byTone = new Map<number, number[]>()
  for (let cell = 0; cell < centers.length; cell++) {
    const tone = Math.round(map.brightness(cell) * (tones.length - 1))
    const same = byTone.get(tone)
    if (same) same.push(cell)
    else byTone.set(tone, [cell])
  }
  for (const [tone, cells] of byTone) {
    context.beginPath()
    for (const cell of cells) hexagon(context, centers[cell], radius)
    context.fillStyle = tones[tone]
    context.fill()
  }
  context.strokeStyle = tones[tones.length - 1]
  for (const { cell, age } of map.ripples) {
    context.beginPath()
    hexagon(context, centers[cell], radius * (1.1 + age * 2.4))
    context.globalAlpha = 0.28 * (1 - age) ** 2
    context.stroke()
  }
  context.globalAlpha = 1
}
