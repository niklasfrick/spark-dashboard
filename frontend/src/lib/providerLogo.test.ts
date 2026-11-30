import { describe, it, expect } from 'vitest'
import { engineProviderLogo, modelAvatar } from './providerLogo'
import { HF_QWEN, QWEN_AVATAR, TINYLLAMA, ollamaEngine } from '@/test/ollama'

describe('modelAvatar', () => {
  it('is the avatar the backend reports, labelled with its organization', () => {
    expect(modelAvatar({ hf_org: 'Qwen', avatar_url: QWEN_AVATAR })).toEqual({
      url: QWEN_AVATAR,
      alt: 'Qwen',
    })
  })

  it('is nothing without an avatar — never a guess from the name (#132)', () => {
    expect(modelAvatar({ hf_org: 'some-org', avatar_url: null })).toBeNull()
    expect(modelAvatar({ hf_org: null, avatar_url: null })).toBeNull()
    expect(modelAvatar(null)).toBeNull()
    expect(modelAvatar(undefined)).toBeNull()
  })
})

describe('engineProviderLogo', () => {
  const served = (avatar_url: string | null) => ({
    model: {
      name: 'llama-3.1-8b-instruct',
      parameter_size: null,
      quantization: null,
      precision: null,
      tensor_type: null,
      model_type: null,
      pipeline_tag: null,
      hf_org: avatar_url ? 'meta-llama' : null,
      avatar_url,
    },
  })

  it('marks a single-model engine with its model’s avatar', () => {
    expect(engineProviderLogo(served('https://cdn/meta.png'))?.url).toBe('https://cdn/meta.png')
    expect(engineProviderLogo(served(null))).toBeNull()
    expect(engineProviderLogo({ model: null })).toBeNull()
  })

  it('marks an Ollama engine only when it holds exactly one model with an avatar', () => {
    expect(engineProviderLogo(ollamaEngine([HF_QWEN]))?.url).toBe(QWEN_AVATAR)
    expect(engineProviderLogo(ollamaEngine([TINYLLAMA]))).toBeNull()
  })

  it('marks an Ollama engine with nothing loaded, or several models, with nothing', () => {
    // One mark would claim one provider for an engine serving several.
    expect(engineProviderLogo(ollamaEngine([]))).toBeNull()
    expect(engineProviderLogo(ollamaEngine([HF_QWEN, TINYLLAMA]))).toBeNull()
    expect(
      engineProviderLogo(
        ollamaEngine([HF_QWEN, { ...HF_QWEN, name: 'hf.co/Qwen/Qwen3-4B-GGUF:Q8_0' }]),
      ),
    ).toBeNull()
  })
})
