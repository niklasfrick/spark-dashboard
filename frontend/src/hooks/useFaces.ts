import { useSyncExternalStore } from 'react'

/**
 * How many files of the page's face are here. A width measured before one came
 * is that of a fallback, so what measures text is drawn again with each.
 */
export function useFaces(): number {
  return useSyncExternalStore(subscribe, loaded)
}

const faces = () => (document.fonts ? [...document.fonts] : [])
const loaded = () => faces().filter(({ status }) => status === 'loaded').length

/** Each file by its own promise: the set reports only once none is under way, and
 *  one that stalls would keep the others from being heard. */
function subscribe(listener: () => void): () => void {
  let subscribed = true
  for (const face of faces()) {
    face.loaded.then(
      () => subscribed && listener(),
      () => {}, // Not to be had: the fallback stays.
    )
  }
  return () => {
    subscribed = false
  }
}
