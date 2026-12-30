import { describe, expect, it } from 'vitest'
import { HF_QWEN, TINYLLAMA, ollamaEngine } from '@/test/ollama'
import { ALIAS, OTHER_ALIAS, publicEngine } from '@/test/publicFeed'
import type { EngineSnapshot } from '@/types/metrics'
import { engineNames } from './engineNames'

/** What a dashboard says of the first of these engines. */
function said(engines: EngineSnapshot[], namesEndpoints = false) {
  const { address, name, nameAlone } = engineNames(engines, namesEndpoints)
  return [address(engines[0]), name(engines[0]), nameAlone(engines[0])]
}

/** An engine at the other alias, which serves `name`. */
const other = (name: string | null, overrides: Partial<EngineSnapshot> = {}) => {
  const { model } = publicEngine()
  return publicEngine(OTHER_ALIAS, { model: name === null ? null : { ...model!, name }, ...overrides })
}

describe('an engine’s name on the public dashboard', () => {
  const WITHOUT = [null, 'vLLM', 'Qwen3-8B, vLLM']
  const WITH = [ALIAS, `vLLM ${ALIAS}`, `Qwen3-8B, vLLM ${ALIAS}`]

  it('goes without the alias while its type or its model tells it apart', () => {
    expect(said([publicEngine()])).toEqual(WITHOUT)
    expect(said([publicEngine(), other('google/gemma-3-27b')])).toEqual(WITHOUT)
    expect(said([publicEngine(), other(null)])).toEqual(WITHOUT)
    expect(said([publicEngine(), other('Qwen/Qwen3-8B', { engine_type: 'Sglang' })])).toEqual(WITHOUT)
  })

  it('has it beside another of the same type and model, running or not', () => {
    expect(said([publicEngine(), other('Qwen/Qwen3-8B')])).toEqual(WITH)
    expect(said([publicEngine(), other('Qwen/Qwen3-8B', { status: { type: 'Stopped' } })])).toEqual(WITH)
    // The organization is not in what a panel says.
    expect(said([publicEngine(), other('someone/Qwen3-8B')])).toEqual(WITH)
  })

  it('has it for two that name no model', () => {
    const nameless = publicEngine(ALIAS, { model: null })
    expect(said([nameless, other(null)])).toEqual([ALIAS, `vLLM ${ALIAS}`, `vLLM ${ALIAS}`])
  })

  it('goes by what an engine has loaded, where it loads models on demand', () => {
    const at = (endpoint: string, ...models: Parameters<typeof ollamaEngine>[0]) =>
      ollamaEngine(models, { endpoint })
    expect(said([at(ALIAS, TINYLLAMA), at(OTHER_ALIAS, HF_QWEN)])[1]).toBe('Ollama')
    expect(said([at(ALIAS), at(OTHER_ALIAS)])[1]).toBe(`Ollama ${ALIAS}`)
  })
})

it('has the host and port on the private dashboard, and leaves the model to the panel', () => {
  const engine = publicEngine('http://localhost:8001')
  const name = 'vLLM localhost:8001'
  expect(said([engine], true)).toEqual(['localhost:8001', name, name])
})
