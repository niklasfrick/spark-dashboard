import { Info } from 'lucide-react'
import { textWidth } from '@/components/charts/labels'
import { useEngineNames } from '@/hooks/useEngineNames'
import { useSite } from '@/hooks/useSite'
import { cn } from '@/lib/utils'
import { modelAvatar } from '@/lib/providerLogo'
import {
  NO_MODEL_LOADED,
  engineDisplayName,
  engineModelLabel,
  formatContextLength,
  formatGpuIndexes,
  formatLoadedModelSize,
  formatUnloadTime,
  modelMetadataWarning,
  shortModelName,
} from '@/lib/format'
import type { EngineSnapshot, EngineType, LoadedModel, ModelInfo } from '@/types/metrics'
import type { ReactNode } from 'react'
import { EngineMark, ProviderMark } from './engineIdentity'
import { PanelFacts } from './PanelFacts'
import { EnginePanelNotice, PanelNotice } from './PanelNotice'
import { PanelTable, type Column } from './PanelTable'
import { usePanelHeader, usePanelSize } from '../panelFrame'
import { FRAME, NARROW_PX, isShort, panelDensity } from './mode'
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
  const { address } = useEngineNames()
  usePanelHeader(target.status === 'resolved' ? { source: address(target.engine) } : null)

  // The identity of "all models" is no identity at all: there is no one model,
  // status or deployment to describe. The "All engines" overview panel is the
  // panel for that question, so the notice points at it rather than pretending.
  if (target.status === 'aggregate') {
    return (
      <PanelNotice
        state="All models"
        advice="Pick a source in the panel settings, or use the “All engines” panel."
      >
        This page shows all models, and this panel describes one engine.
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
    ':scope > :first-child > :first-child, dl > div, [role=alert]',
  )
  const density = panelDensity(size)
  const small = density === 'small'
  // An engine that loads models on demand and holds one is about that one. With
  // another number it is about the list, and has its facts in the same place
  // whether that is empty or not.
  const lists = loaded != null && loaded.length !== 1
  const only = lists ? null : (loaded?.[0] ?? model)
  const listed = lists && !small ? loaded : []
  const beside = size.width >= FACTS_FROM_PX
  // With no list to keep the height for, that one row is all there is.
  const alone = beside && (small || !lists)
  const roomy = beside || (!small && (!lists || !isShort(size.height)))
  const warning = modelMetadataWarning(engine.model_metadata_error, useSite().reader)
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
  // absence: the model may well be loaded, only its name is unreadable.
  const headline =
    engineModelLabel({
      model: model && officiallyNamed(model),
      loaded_models: loaded?.map(officiallyNamed),
    }) ?? (warning ? 'Model name unavailable' : NO_MODEL_LOADED)
  // What a request has to say to reach the model. A list has it in its rows.
  const ids = loaded ? loaded.map(({ name }) => name) : [model?.served_name].filter(Boolean)
  const id = listed.length > 0 ? '' : ids.join(', ')
  // One row of the grid on a small screen holds the headline and one line.
  const low = size.height > 0 && size.height < ID_FROM_PX
  const identified = id !== '' && id !== headline && (beside || !low)
  // The names in full, organization and all, for the headline's tooltip.
  const fullName = [...new Set([headline, model?.name, ...ids])].filter(Boolean).join(', ')
  // As high as the lines beside it.
  const logo =
    narrow && low ? 'size-4' : compact ? 'size-8' : low || (lists && !small) ? 'size-11' : 'size-14'
  // The largest that has the name in one line.
  const inner = size.width - 2 * FRAME[density].padX
  const room = (beside ? Math.max(inner / 3, BESIDE_MIN_PX) - 24 : inner) - (compact ? 44 : 68)
  const fits = (px: number) => size.width === 0 || textWidth(headline, true, px) <= room
  const nameSize =
    alone && fits(24)
      ? 'text-2xl leading-7'
      : !compact && fits(18)
        ? 'text-lg'
        : fits(14) || !small
          ? 'text-sm'
          : 'text-xs'
  const status = (
    <span title={failure ?? warning ?? undefined}>
      {STATUS_LABELS[engine.status.type]}
      {/* A short panel has no room for the warning that says why. */}
      {warning && model && !compact && <span>, name not confirmed</span>}
      {/* Where the facts have no room, on a phone. */}
      {!roomy && !low && !compact && only?.hf_org && <span>, provider {only.hf_org}</span>}
    </span>
  )
  const facts = engineFacts(engine, only)

  return (
    <div
      ref={bodyRef}
      className={cn(
        'flex h-full min-h-0 flex-col gap-2.5 overflow-y-auto',
        alone && 'justify-center-safe',
      )}
    >
      {/* A panel as wide as the page and one row tall is the Standard layout's
          header. */}
      <div className={cn('flex', beside ? 'items-start' : 'flex-col gap-2.5')}>
        <div
          className={cn(
            'flex min-w-0',
            narrow && !low ? 'flex-col gap-1.5' : 'items-center gap-3',
            beside && 'w-1/3 min-w-64 shrink-0 pr-6',
          )}
        >
          <ProviderMark
            logo={modelAvatar(only)}
            fallback={<EngineMark type={engine.engine_type} className={logo} />}
            className={logo}
          />
          <div className="min-w-0">
            {/* Two lines in the narrowest, whatever the name. */}
            <p
              className={cn(
                'font-bold',
                narrow ? 'h-8 text-xs' : nameSize,
                small && !narrow ? 'truncate' : 'line-clamp-2 wrap-anywhere',
              )}
              title={fullName}
            >
              {headline}
            </p>
            {identified && (
              <p
                className={cn(
                  'text-xs text-ink-2',
                  beside && small ? 'truncate' : 'line-clamp-2 wrap-anywhere',
                )}
                title={id}
              >
                {lists ? 'Model IDs' : 'Model ID'} <span className="text-ink select-all">{id}</span>
              </p>
            )}
            {!beside && <p className="text-xs text-ink-2">{status}</p>}
          </div>
        </div>
        {roomy && (
          <PanelFacts
            facts={beside ? [{ name: 'Status', value: status }, ...facts] : facts}
            spread={beside}
          />
        )}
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

      {/* An engine holding several models (Ollama) itemizes them. A small panel
          has the headline alone. */}
      {listed.length > 0 && (
        <div className="min-h-12 flex-1">
          <PanelTable
            label="Loaded models"
            columns={(compact ? compactLoadedModelColumns : loadedModelColumns)(engine.engine_type)}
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

/** The model under the name its provider gave it, where that is known. */
const officiallyNamed = <Model extends ModelInfo | LoadedModel>(model: Model): Model => ({
  ...model,
  name: model.official_name ?? model.name,
})

/** From this width the facts stand beside the headline. */
const FACTS_FROM_PX = 560

/** Under this width the headline is smaller, and a model that is loaded has
 *  its size below its name. */
const COMPACT_PX = 240

/** The least the headline has beside its facts, `min-w-64`. */
const BESIDE_MIN_PX = 256

/** From this height the headline, the id and the status have a line each. */
const ID_FROM_PX = 96

/** Everything the backend could tell about the deployment and the weights. Each
 *  is left out when unknown rather than shown as a dash. */
function engineFacts(
  { engine_type, deployment_mode, gpu_indexes, model }: EngineSnapshot,
  only: ModelInfo | LoadedModel | null,
) {
  const loaded = only && 'size_bytes' in only ? only : null
  const facts: Array<{ name: string; value: ReactNode }> = [
    ...(only?.hf_org ? [{ name: 'Provider', value: only.hf_org }] : []),
    {
      name: 'Engine',
      value: (
        <>
          <EngineMark type={engine_type} />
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
    Parameters: only?.parameter_size?.replace(/ params$/, ''),
    Precision: model?.precision,
    Quantization: only?.quantization,
    Tensors: model?.tensor_type,
    Architecture: model?.model_type,
    Task: model?.pipeline_tag,
    Context: loaded && formatContextLength(loaded.context_length),
    Memory: loaded && (
      <span title={formatUnloadTime(loaded.expires_at) ?? undefined}>{formatLoadedModelSize(loaded)}</span>
    ),
  }
  for (const [name, value] of Object.entries(weights)) if (value) facts.push({ name, value })
  return facts
}

/**
 * The models an engine that loads them on demand holds right now, with what the
 * engine says about each. Drawn from the snapshot alone, so a model loaded or
 * unloaded shows on the next tick.
 *
 * Each row carries its own provider mark. The engine as a whole can hold several
 * providers' models, which is why the headline above wears one only for exactly
 * one.
 */
const loadedModelColumns = (engine: EngineType): Column<LoadedModel>[] => [
  { head: 'Model', fill: true, cell: (model) => <LoadedName model={model} engine={engine} /> },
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
const compactLoadedModelColumns = (engine: EngineType): Column<LoadedModel>[] => [
  {
    head: 'Model and memory',
    fill: true,
    cell: (model) => (
      <LoadedName model={model} engine={engine} size={formatLoadedModelSize(model)} />
    ),
  },
]

function LoadedName({
  model,
  engine,
  size,
}: {
  model: LoadedModel
  engine: EngineType
  size?: string
}) {
  const name = shortModelName(officiallyNamed(model).name)
  return (
    <div className="flex min-w-0 items-center gap-2 py-0.5">
      <ProviderMark
        logo={modelAvatar(model)}
        fallback={<EngineMark type={engine} className="size-6" />}
        className="size-6"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate" title={name}>
          {name}
        </p>
        <p className="flex gap-2 text-xs text-ink-2">
          {model.name !== name && (
            <span className="shrink-99 truncate select-all" title={model.name}>
              {model.name}
            </span>
          )}
          {size && <span className="whitespace-normal">{size}</span>}
        </p>
      </div>
    </div>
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
