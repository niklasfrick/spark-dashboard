import type { EngineSnapshot, ModelInfo } from '@/types/metrics'

export interface ProviderLogo {
  url: string
  alt: string
}

/**
 * The mark of one model: the Hugging Face avatar of the organization owning the
 * repo the engine loaded, labelled with that organization. Null when the backend
 * found no avatar — no repo, a library model, an org without a picture — and
 * never guessed from the model's name (#132).
 */
export function modelAvatar(
  model: Pick<ModelInfo, 'hf_org' | 'avatar_url'> | null | undefined,
): ProviderLogo | null {
  return model?.avatar_url ? { url: model.avatar_url, alt: model.hf_org ?? '' } : null
}

/**
 * The provider mark for an engine as a whole. A single-model engine type is
 * marked by its model. An engine holding a list of models (Ollama) is marked
 * only when it holds exactly one: with none loaded there is nothing to mark,
 * and with several one mark would claim one provider for all of them.
 */
export function engineProviderLogo(
  engine: Pick<EngineSnapshot, 'model' | 'loaded_models'>,
): ProviderLogo | null {
  const loaded = engine.loaded_models
  if (loaded == null) return modelAvatar(engine.model)
  return loaded.length === 1 ? modelAvatar(loaded[0]) : null
}
