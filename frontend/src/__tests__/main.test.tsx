import { act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The first thing on the page waits for the face its room is measured in, and
// not for long: a monitor has to show its values with or without it.
vi.mock('../App', () => ({ default: () => <p>42 °C</p> }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  document.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
  Reflect.deleteProperty(document, 'fonts')
})

/** Opens the page with files of the face that load like this. */
async function open(load: () => Promise<unknown>) {
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load } })
  await act(() => import('../main'))
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

it('draws at once in a face that is here', async () => {
  await open(() => Promise.resolve([]))
  await wait(0)
  expect(document.body).toHaveTextContent('42 °C')
})

it('draws at once where a file cannot be had', async () => {
  await open(() => Promise.reject(new Error('404')))
  await wait(0)
  expect(document.body).toHaveTextContent('42 °C')
})

it('draws without a file that stalls, after a moment', async () => {
  await open(() => new Promise(() => {}))
  await wait(100)
  expect(document.body).not.toHaveTextContent('42 °C')
  await wait(400)
  expect(document.body).toHaveTextContent('42 °C')
})
