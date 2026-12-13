// useMetrics owns the socket and the moment a snapshot enters React. The
// tick is data: every received snapshot flushes immediately (unless the tab
// is hidden, where pendingRef coalesces the newest until visibility returns).
// The interval timer is a watchdog only — stale detection and silent-socket
// redial — and must not grow a data-flush role back: a wall-clock loop in the
// render path is what the slide design removed.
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
          // Keep the events of a snapshot that has not been ingested yet.
          const dropped = pendingRef.current?.gpu_events
          if (dropped?.length) data.gpu_events = [...dropped, ...(data.gpu_events ?? [])].slice(-100)

          // The tick is data: each received snapshot advances the frame, so it
          // goes straight into React. The hidden tab is the one exception — a
          // throttled page should not re-render, and pendingRef stays the
          // coalescer that keeps only the newest snapshot until it is visible
          // again (visibilitychange flushes it).
          if (document.hidden) {
            pendingRef.current = data
            return
          }
          pendingRef.current = null
          setMetrics(data)
          setIsStale(false)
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

  // The watchdog: the data path is receipt-driven now (above), so this timer
  // exists solely to notice silence — the stale badge after 5 s, and a
  // silent-socket redial after 15 s. A path that died without a close frame
  // never fires onclose; the redial is what recovers it.
  useEffect(() => {
    function watchdog() {
      if (document.hidden) return
      if (connectionStatus === 'connected' && lastMessageTime.current > 0) {
        const silentFor = Date.now() - lastMessageTime.current
        setIsStale(silentFor > 5000)
        if (silentFor > SILENT_SOCKET_MS && wsRef.current) {
          wsRef.current.onclose = null
          wsRef.current.close()
          lastMessageTime.current = Date.now()
          setConnectionStatus('reconnecting')
          connectRef.current()
        }
      }
    }

    // When the tab becomes visible again, flush the coalesced snapshot.
    function onVisible() {
      if (!document.hidden && pendingRef.current) {
        const data = pendingRef.current
        pendingRef.current = null
        setMetrics(data)
        setIsStale(false)
      }
    }

    const id = setInterval(watchdog, 2000)
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [connectionStatus])

  return { metrics, connectionStatus, isStale }
}
