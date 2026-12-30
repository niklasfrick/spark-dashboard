import type { GroupCoverage } from '@/lib/engineAggregate'
import type { EngineNames } from '@/lib/engineNames'
import { coverageNote, engineModelLabel, modelMetadataWarning } from '@/lib/format'
import { engineProviderLogo, type ProviderLogo } from '@/lib/providerLogo'
import type { Reader } from '@/lib/site'
import type { PanelHeader } from '../panelFrame'
import type { AggregateEngineTarget, ResolvedEngineTarget } from './useEnginePanel'

/**
 * The engine a panel resolved to, named — or null on a host running a single
 * engine, where the panel title alone is unambiguous.
 *
 * On a host running several, every engine panel says whose numbers it is
 * showing. Two panels pinned to two engines otherwise differ only by their
 * position on the page, and a panel that has followed the page selection
 * somewhere else would look identical to one that has not.
 *
 * A panel following a page configured to show all models is named on the same
 * terms: "All models" is what its numbers are, and a combined figure wearing no
 * name would read as one engine's.
 */
export function engineLabel(
  resolution: ResolvedEngineTarget | AggregateEngineTarget,
  nameOf: EngineNames['name'],
): string | null {
  if (resolution.status === 'aggregate') return 'All models'
  return resolution.multiEngine ? nameOf(resolution.engine) : null
}

/** How a panel says which engine it is showing. */
export interface EngineIdentity {
  /** The engine process, named as `EngineNames` has it. Null on a
   *  single-engine host. */
  label: string | null
  /** The model it is serving, without its organization prefix — for an engine
   *  holding several (Ollama), the first and how many more, or "No model
   *  loaded". Null on a single-engine host, and where a single-model engine
   *  has reported no model. */
  model: string | null
  /** The provider of that model. Null on a single-engine host, for a model no
   *  shipped provider is recognized from, and for an engine holding no one
   *  model. */
  logo: ProviderLogo | null
  /** Why `model` may be wrong: the engine refused to say what it serves, so
   *  the name (if any) is only the launch command line's word for it. Null
   *  when there is nothing to warn about. */
  modelWarning: string | null
  /** How many engines the combined figures cover — "2 of 3 reporting" — when
   *  that is not every running engine. Null when it is, and for a single
   *  engine, whose figures are only ever its own. */
  coverage: string | null
}

/**
 * Every part of the identity a panel wears, resolved together because they are
 * only ever shown together.
 *
 * All three say different things. The model is what an operator thinks in and
 * reads first; the endpoint is what actually identifies the engine, because two
 * of them can legitimately serve the same model; the mark is the provider, at a
 * glance. All are absent on a single-engine host, where there is nothing to
 * tell apart and the row would only cost the panel height.
 *
 * The aggregate wears an identity **unconditionally**, single-engine hosts
 * included: a combined figure is a different thing from an engine's own, and
 * the row is the only place the panel says so.
 */
export function engineIdentity(
  resolution: ResolvedEngineTarget | (AggregateEngineTarget & { coverage?: GroupCoverage }),
  names: EngineNames,
  reader: Reader = 'operator',
): EngineIdentity {
  if (resolution.status === 'aggregate') {
    return {
      // Every engine serving, whatever the figures cover: the coverage is its
      // own part of the row, so neither number has to stand for the other.
      label: `${resolution.running} of ${resolution.total} serving`,
      model: 'All models',
      logo: null,
      modelWarning: null,
      coverage: resolution.coverage ? coverageNote(resolution.coverage) : null,
    }
  }

  if (!resolution.multiEngine) {
    return { label: null, model: null, logo: null, modelWarning: null, coverage: null }
  }

  const { engine } = resolution
  return {
    label: names.name(engine),
    model: engineModelLabel(engine),
    logo: engineProviderLogo(engine),
    modelWarning: modelMetadataWarning(engine.model_metadata_error, reader),
    coverage: null,
  }
}

/** The identity as the panel's header names it. On a host with one engine,
 *  the model it serves. */
export function engineSource(
  target: ResolvedEngineTarget | (AggregateEngineTarget & { coverage?: GroupCoverage }),
  names: EngineNames,
  reader: Reader,
): Pick<PanelHeader, 'source' | 'sourceTitle' | 'logo' | 'warning'> {
  const { model, label, coverage, logo, modelWarning } = engineIdentity(target, names, reader)
  const parts = [model, label, coverage].filter((part) => part !== null)
  if (parts.length === 0 && target.status === 'resolved') {
    return { source: engineModelLabel(target.engine) ?? names.name(target.engine) }
  }
  return {
    source: parts.join(', '),
    sourceTitle: [...parts, modelWarning].filter(Boolean).join('. '),
    logo,
    warning: modelWarning,
  }
}
