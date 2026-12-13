import { useState, useEffect, useRef } from 'react'
import type { MetricsSnapshot } from '../types/metrics'

// shortcut: assumes --poll-interval well under 15 s (the page cannot see it), send the interval in the snapshot if slower polls must be supported.
const SILENT_SOCKET_MS = 15000

export type ConnectionStatus = 'connected' | 'reconnecting' | 'disconnected'

export function useMetrics() {
  const [metrics, setMetrics] = useState<MetricsSnapshot | null>(null)
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected')
  const [isStale, setIsStale] = useState(false)
  const lastMessageTime = useRef<number>(0)
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)
  const attemptRef = useRef(0)
  const pendingRef = useRef<MetricsSnapshot | null>(null)
  const initialFlushDone = useRef(false)
  const connectRef = useRef<() => void>(() => {})

  // `connect` is declared inside the effect rather than as a `useCallback`
  // because the reconnect path schedules `connect` itself. A `useCallback`
  // cannot reference its own binding without reading it before it is
  // initialised; a function declaration in the effect scope is hoisted, so
  // the self-reference is well-defined. The socket is a mount-scoped external
  // resource, so the effect is its natural owner anyway.
  useEffect(() => {
    function connect() {
      const wsUrl = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`
      const ws = new WebSocket(wsUrl)
      wsRef.current = ws

      ws.onopen = () => {
        setConnectionStatus('connected')
        attemptRef.current = 0
      }

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as MetricsSnapshot
          lastMessageTime.current = Date.now()
          // A hidden tab flushes only the newest snapshot; keep the events of the one it replaces.
          const dropped = pendingRef.current?.gpu_events
          if (dropped?.length) data.gpu_events = [...dropped, ...(data.gpu_events ?? [])].slice(-100)
          pendingRef.current = data
          // Every snapshot is rendered as it arrives, so each sample reaches the history.
          // A hidden tab holds the newest until it is shown, except the very first, so the UI isn't blank.
          if (!document.hidden || !initialFlushDone.current) {
            initialFlushDone.current = true
            setMetrics(data)
            pendingRef.current = null
            setIsStale(false)
          }
        } catch { /* ignore parse errors */ }
      }

      ws.onclose = () => {
        wsRef.current = null
        setConnectionStatus('reconnecting')
        const delay = Math.min(1000 * Math.pow(2, attemptRef.current), 10000)
        attemptRef.current++
        reconnectTimeout.current = setTimeout(connect, delay)
      }

      ws.onerror = () => {
        ws.close()
      }
    }

    connectRef.current = connect
    connect()
    return () => {
      wsRef.current?.close()
      if (reconnectTimeout.current) clearTimeout(reconnectTimeout.current)
    }
  }, [])

  // Periodic check: flush a snapshot held while the tab was hidden, and watch for a silent socket.
  // Skips when the tab is hidden so the browser can fully throttle the page.
  useEffect(() => {
    function flush() {
      if (document.hidden) return
      if (pendingRef.current) {
        setMetrics(pendingRef.current)
        pendingRef.current = null
        setIsStale(false)
      } else if (connectionStatus === 'connected' && lastMessageTime.current > 0) {
        const silentFor = Date.now() - lastMessageTime.current
        setIsStale(silentFor > 5000)
        // A path that died without a close frame never fires onclose; drop it and dial again.
        if (silentFor > SILENT_SOCKET_MS && wsRef.current) {
          wsRef.current.onclose = null
          wsRef.current.close()
          lastMessageTime.current = Date.now()
          setConnectionStatus('reconnecting')
          connectRef.current()
        }
      }
    }

    // When the tab becomes visible again, flush immediately
    function onVisible() {
      if (!document.hidden) flush()
    }

    const id = setInterval(flush, 2000)
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [connectionStatus])

  return { metrics, connectionStatus, isStale }
}
