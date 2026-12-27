import { Info } from 'lucide-react'
import { cn } from '@/lib/utils'
import { engineProviderLogo, modelAvatar } from '@/lib/providerLogo'
import {
  NO_MODEL_LOADED,
  engineDisplayName,
  engineIconPath,
  engineModelLabel,
  formatContextLength,
  formatEndpoint,
  formatGpuIndexes,
  formatLoadedModelSize,
  formatUnloadTime,
  modelMetadataWarning,
  shortModelName,
} from '@/lib/format'
import type { EngineSnapshot, LoadedModel } from '@/types/metrics'
import type { ReactNode } from 'react'
import { ProviderMark } from './engineIdentity'
import { PanelFacts } from './PanelFacts'
import { EnginePanelNotice, PanelNotice } from './PanelNotice'
import { PanelTable, type Column } from './PanelTable'
import { usePanelHeader, usePanelSize } from '../panelFrame'
import { NARROW_PX, isShort, panelDensity } from './mode'
import { useEngineTarget } from './useEnginePanel'
import { useWholeRows } from './useWholeRows'
import type { PanelContentProps } from '../panelRegistry'

/**
 * Which engine this is, and what it is serving — the identity the fixed
 * dashboard carried in its engine header, as a panel of its own.
 *
 * It is a panel rather than a row repeated on all six metric panels for the
 * obvious reason: an operator would then be reading the same model name and the
 * same chips six times over on one page. Placed once, it says what the metric
 * panels around it are measuring.
 *
 * Bound like every other engine panel, so a host running two models can put one
 * of these above each column.
 */
export function EngineStatusPanel({ panel }: PanelContentProps) {
  // The raw target, not `useEnginePanel`: an engine that is loading a model or
  // has stopped still has an identity, and that is exactly when an operator
  // wants to read it. Gating on metrics would blank the panel that explains why
  // there are none.
  const target = useEngineTarget(panel)
  usePanelHeader(
    target.status === 'resolved' ? { source: formatEndpoint(target.engine.endpoint) } : null,
  )

  // The identity of "all models" is no identity at all: there is no one model,
  // status or deployment to describe. The "All engines" overview panel is the
  // panel for that question, so the notice points at it rather than pretending.
  if (target.status === 'aggregate') {
    return (
      <PanelNotice state="All models">
        This page shows all models, and this panel describes one engine. Pick a source in the panel
        settings, or use the “All engines” panel.
      </PanelNotice>
    )
  }

  if (target.status !== 'resolved') return <EnginePanelNotice resolution={target} />

  return <EngineIdentity engine={target.engine} />
}

function EngineIdentity({ engine }: { engine: EngineSnapshot }) {
  const { model, loaded_models: loaded } = engine
  const size = usePanelSize()
  const bodyRef = useWholeRows<HTMLDivElement>(
    ':scope > :first-child p, dl > div, [role=alert]',
  )
  const small = panelDensity(size) === 'small'
  const listed = small ? [] : (loaded ?? [])
  // What does not fit beside the headline goes below it, unless a list of
  // models would have no room there. Loaded ones or none, or the facts would
  // come and go with them.
  const beside = size.width >= FACTS_FROM_PX
  const roomy = beside || (!small && (!loaded || !isShort(size.height)))
  const logo = engineProviderLogo(engine)
  const warning = modelMetadataWarning(engine.model_metadata_error)
  const failure = engine.status.type === 'Error' ? engine.status.message : null
  // The backend joins an error to its causes, and what it came from is last.
  const cause = failure?.split(': ').at(-1)
  const compact = size.width > 0 && size.width < COMPACT_PX
  const narrow = compact && size.width < NARROW_PX
  // The model is the headline; the endpoint is already on the frame's title
  // row, so repeating it here would spend the panel's widest line on it twice.
  // With no model to name, the absence is the headline — it is the thing an
  // operator has to act on, not a footnote under a blank line. When the
  // engine refused to say, the refusal is a better headline than a generic
  // absence: the model may well be loaded, only its name is unreadable. An
  // engine holding a list of models (Ollama) is headlined by that list.
  const headline =
    engineModelLabel(engine) ?? (warning ? 'Model name unavailable' : NO_MODEL_LOADED)
  // The names in full, organization and all, for the headline's tooltip.
  const fullName = loaded
    ? [headline, ...loaded.map(({ name }) => name)].join(', ')
    : (model?.name ?? headline)

  return (
    <div ref={bodyRef} className="flex h-full min-h-0 flex-col gap-2.5 overflow-y-auto">
      {/* One wrapping row rather than a column: in a panel as wide as the page
          and one row tall, the Standard layout's header, the facts sit beside
          the headline instead of below the panel's edge. The headline has all
          the width they leave, so they stay where they are with another one. */}
      <div className={cn('flex gap-x-8 gap-y-2.5', beside ? 'flex-wrap items-center' : 'flex-col')}>
        <div className={cn('flex min-w-0 items-center gap-2.5', beside && 'flex-1 basis-60')}>
          {logo && <ProviderMark logo={logo} large />}
          <div className="min-w-0">
            {/* Two lines in the narrowest, whatever the name. */}
            <p
              className={cn(
                'font-bold',
                narrow ? 'line-clamp-2 h-8 text-xs' : 'truncate',
                !narrow && (compact ? 'text-sm' : 'text-lg'),
              )}
              title={fullName}
            >
              {headline}
            </p>
            <p className="text-xs text-ink-2" title={failure ?? undefined}>
              {STATUS_LABELS[engine.status.type]}
              {/* A short panel has no room for the warning that says why. */}
              {warning && model && !compact && <span>, name not confirmed</span>}
            </p>
          </div>
        </div>
        {roomy && <PanelFacts facts={engineFacts(engine)} />}
      </div>

      {/* The warning accompanies whatever name resolved rather than replacing
          it: the fallback from the launch command line is still the best
          guess there is, but an operator has to know it is only a guess, and
          how to make it not one. */}
      {[cause, warning].map(
        (note) =>
          note && (
            <div
              key={note}
              role="alert"
              title={note === cause ? failure! : undefined}
              className="flex max-w-[64ch] shrink-0 gap-1.5 text-xs"
            >
              <Info aria-hidden />
              <p className="min-w-0 wrap-anywhere">{note}</p>
            </div>
          ),
      )}

      {/* An engine holding a list of models (Ollama) itemizes it. With none
          loaded there is nothing to list: the headline already says so, and
          the engine is still running. A small panel has the headline alone. */}
      {listed.length > 0 && (
        <div className="min-h-12 flex-1">
          <PanelTable
            label="Loaded models"
            columns={compact ? COMPACT_LOADED_MODEL : LOADED_MODEL}
            rows={listed}
            rowKey={({ name }) => name}
            // Hovering a row says when the engine will unload it.
            rowTitle={({ expires_at }) => formatUnloadTime(expires_at) ?? undefined}
          />
        </div>
      )}
    </div>
  )
}

/** From this width the facts stand beside the headline. */
const FACTS_FROM_PX = 560

/** Under this width the headline is smaller, and a model that is loaded has
 *  its size below its name. */
const COMPACT_PX = 240

/** Everything the backend could tell about the deployment and the weights. Each
 *  is left out when unknown rather than shown as a dash. */
function engineFacts({ engine_type, deployment_mode, gpu_indexes, model }: EngineSnapshot) {
  const facts: Array<{ name: string; value: ReactNode }> = [
    {
      name: 'Engine',
      value: (
        <>
          <ProviderMark logo={{ url: engineIconPath(engine_type), alt: '' }} />
          {engineDisplayName(engine_type)}
        </>
      ),
    },
    { name: 'Runs', value: deployment_mode === 'Docker' ? 'Docker' : 'Direct' },
  ]
  if (gpu_indexes && gpu_indexes.length > 0) {
    facts.push({ name: 'Device', value: formatGpuIndexes(gpu_indexes) })
  }
  const weights = {
    // The backend's word for a size it counted itself is "32.8B params".
    Parameters: model?.parameter_size?.replace(/ params$/, ''),
    Precision: model?.precision,
    Quantization: model?.quantization,
    Tensors: model?.tensor_type,
    Architecture: model?.model_type,
    Task: model?.pipeline_tag,
  }
  for (const [name, value] of Object.entries(weights)) if (value) facts.push({ name, value })
  return facts
}

/**
 * The models an engine that loads them on demand holds right now, with what the
 * engine says about each. Drawn from the snapshot alone, so a model loaded or
 * unloaded shows on the next tick.
 *
 * Each row carries its own provider mark where the model has a Hugging Face
 * avatar. The engine as a whole can hold several providers' models, which is why
 * the headline above wears a mark only for exactly one.
 */
const LOADED_MODEL: Column<LoadedModel>[] = [
  { head: 'Model', fill: true, cell: (model) => <LoadedName model={model} /> },
  { head: 'Parameters', cell: (model) => model.parameter_size, numeric: true, from: 420 },
  { head: 'Quantization', cell: (model) => model.quantization, from: 500 },
  {
    head: 'Context',
    cell: (model) => formatContextLength(model.context_length),
    numeric: true,
    from: 580,
  },
  { head: 'Memory', cell: (model) => formatLoadedModelSize(model), numeric: true },
]

/** One column in a panel too narrow for a name beside its size. */
const COMPACT_LOADED_MODEL: Column<LoadedModel>[] = [
  {
    head: 'Model and memory',
    fill: true,
    cell: (model) => (
      <div className="py-1 whitespace-normal">
        <LoadedName model={model} />
        <p className="text-xs text-ink-2">{formatLoadedModelSize(model)}</p>
      </div>
    ),
  },
]

function LoadedName({ model }: { model: LoadedModel }) {
  const logo = modelAvatar(model)
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {logo && <ProviderMark logo={logo} />}
      <span className="truncate" title={model.name}>
        {shortModelName(model.name)}
      </span>
    </span>
  )
}

/**
 * What the engine is doing, in the operator's words rather than the wire's.
 * Deliberately says nothing about the model — that is the headline's job, and
 * an engine with metrics but no readable model is still serving. What failed is
 * a sentence of its own, since no one line holds it.
 */
const STATUS_LABELS: Record<EngineSnapshot['status']['type'], string> = {
  Error: 'Health check failed',
  Stopped: 'Stopped',
  Loading: 'Loading',
  Running: 'Serving',
}
