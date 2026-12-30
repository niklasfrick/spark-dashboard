import { engineDisplayName, engineModelLabel, formatEndpoint } from './format'
import type { EngineIdentity } from './identity'
import type { EngineSnapshot } from '@/types/metrics'

/** What of an engine its names are made from. */
export type NamedEngine = EngineIdentity & Pick<EngineSnapshot, 'model' | 'loaded_models'>

/** How this dashboard names the engines of one snapshot. */
export interface EngineNames {
  /** Which engine of its type it is: its host and port, or its alias on the
   *  public dashboard. Null where the alias is left out. */
  address: (engine: NamedEngine) => string | null
  /** The engine type and the address, for where its model is named beside it. */
  name: (engine: NamedEngine) => string
  /** The same for where nothing beside it names the model. */
  nameAlone: (engine: NamedEngine) => string
}

/**
 * The private dashboard always gives the host and port, which say where an
 * engine is. An alias is of no use to a reader. So the public dashboard
 * (`namesEndpoints` is false) gives it only where another of `engines` has the
 * same type and the same model, as a panel words that, and nothing else tells
 * the two apart.
 */
export function engineNames(
  engines: readonly NamedEngine[],
  namesEndpoints: boolean,
): EngineNames {
  const hasTwin = (engine: NamedEngine) =>
    engines.some(
      (other) =>
        other.endpoint !== engine.endpoint &&
        other.engine_type === engine.engine_type &&
        engineModelLabel(other) === engineModelLabel(engine),
    )
  const address = (engine: NamedEngine) =>
    namesEndpoints || hasTwin(engine) ? formatEndpoint(engine.endpoint) : null
  const name = (engine: NamedEngine) =>
    [engineDisplayName(engine.engine_type), address(engine)].filter(Boolean).join(' ')
  return {
    address,
    name,
    nameAlone: (engine) =>
      namesEndpoints
        ? name(engine)
        : [engineModelLabel(engine), name(engine)].filter(Boolean).join(', '),
  }
}
