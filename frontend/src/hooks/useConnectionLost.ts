import { createContext, useContext } from 'react'

/**
 * Whether the page has lost the backend, so that nothing on it is known about
 * now: panels keep the last values and give up every state colour. False
 * outside a provider, as in a panel rendered on its own.
 */
export const ConnectionLostContext = createContext(false)

export function useConnectionLost(): boolean {
  return useContext(ConnectionLostContext)
}
