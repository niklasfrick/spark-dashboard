import { useSyncExternalStore } from 'react'
import {
  parseEngineRotation,
  serializeEngineRotation,
  type EngineRotationSetting,
} from '@/lib/engineRotation'
import { storedSetting } from '@/lib/storedSetting'

/**
 * A new key rather than the pre-0.14 `spark-dashboard:engine-rotation-interval`.
 * The old carousel wrote its on-by-default state back on every mount, so that
 * key reads "on" in every browser that ever opened an old build — reusing it
 * would turn rotation on in browsers where nobody chose it.
 */
const setting = storedSetting(
  'spark-dashboard:engine-rotation',
  parseEngineRotation,
  serializeEngineRotation,
)

/**
 * Whether this browser rotates engines, and how fast — off, or one of the
 * intervals in `lib/engineRotation`. A kiosk sets it once and keeps it across
 * reloads and reboots.
 */
export function useEngineRotationSetting(): [
  EngineRotationSetting,
  (next: EngineRotationSetting) => void,
] {
  return [useSyncExternalStore(setting.subscribe, setting.read), setting.choose]
}
