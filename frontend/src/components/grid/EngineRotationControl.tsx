import type { CSSProperties } from 'react'
import { Select } from '@/components/ui/controls'
import type { EngineRotation } from '@/hooks/useEngineRotation'
import {
  ROTATION_INTERVALS,
  engineRotationLabel,
  parseEngineRotation,
  serializeEngineRotation,
  type EngineRotationSetting,
} from '@/lib/engineRotation'

/** Off first, then every interval: the choices the control offers, in order. */
const OPTIONS = [null, ...ROTATION_INTERVALS].map((setting: EngineRotationSetting) => ({
  value: serializeEngineRotation(setting),
  label: setting === null ? 'Rotation off' : `Rotate every ${engineRotationLabel(setting)}`,
}))

/**
 * This browser's engine rotation: off, or how long each target is held — and,
 * while it runs, the countdown to the next step.
 *
 * It sits in the edit bar beside the page config because the two answer the
 * same question, what following panels show, at different scopes: the page
 * config writes the page's default for everyone, and this steps away from it
 * for this browser only. Nothing here is written to the configuration.
 *
 * The countdown is a CSS animation restarted per step, so the browser draws it
 * without a React render per frame, and it says the page is moving on its own
 * before the panels do. Following panels name what they are showing, so which
 * target the page is on stays legible without the control repeating it.
 *
 * With fewer than two engines running there is nothing to rotate between, and
 * no control.
 */
export function EngineRotationControl({ rotation }: { rotation: EngineRotation }) {
  const { setting, choose, available, running, stepKey } = rotation
  if (!available) return null

  return (
    <span
      title={
        running
          ? `Following engine panels step through all models and each running engine every ${engineRotationLabel(setting)}.`
          : 'Step following engine panels through all models and each running engine.'
      }
      className="relative inline-flex"
    >
      <Select
        className="w-full"
        aria-label="Engine rotation"
        value={serializeEngineRotation(setting)}
        options={OPTIONS}
        onChange={(event) => choose(parseEngineRotation(event.target.value))}
      />
      {running && (
        <span
          // Keyed by the step, so a new countdown restarts the animation from
          // full rather than continuing the last one.
          key={stepKey}
          data-testid="engine-rotation-countdown"
          aria-hidden
          className="engine-rotation-bar pointer-events-none absolute inset-x-px bottom-px h-0.5 bg-select"
          style={{ '--rotation-duration': `${setting}ms` } as CSSProperties}
        />
      )}
    </span>
  )
}
