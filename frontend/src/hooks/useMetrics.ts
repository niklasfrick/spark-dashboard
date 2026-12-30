// useMetrics owns the socket that feeds the metrics store. Each connection
// first asks for the history the backend kept after the newest snapshot the
// store holds, so a page opens on full charts and a reconnect fills its gap,
// then ingests every live snapshot as it arrives. The history comes gzipped;
// live snapshots that land while it is unpacked wait and follow it. A hidden
// tab ingests nothing; once visible it redials, and the history refills the
// span it skipped. The interval timer is a watchdog: the stale badge and the
// silent-socket redial.
import { useState, useEffect, useRef } from 'react'
import type { MetricsHistoryStore } from '../lib/metricsHistoryStore'
import type { MetricsSnapshot } from '../types/metrics'
import { useSite } from './useSite'

// shortcut: assumes --poll-interval well under 15 s (the page cannot see it), send the interval in the snapshot if slower polls must be supported.
const SILENT_SOCKET_MS = 15000

export type ConnectionStatus = 'connected' | 'reconnecting' | 'disconnected'

/** The snapshots in the backend's gzipped history frame, oldest first. */
async function unpackHistory(gzipped: ArrayBuffer): Promise<MetricsSnapshot[]> {
  const json = new Response(gzipped).body!.pipeThrough(new DecompressionStream('gzip'))
  return (await new Response(json).json()) as MetricsSnapshot[]
}

export function useMetrics(store: MetricsHistoryStore) {
  const { feedPath } = useSite()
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
      const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(
        `${scheme}//${window.location.host}${feedPath}?since=${store.newestTimestamp()}`,
      )
      ws.binaryType = 'arraybuffer'
      wsRef.current = ws
      /** Live snapshots that landed while the history is unpacked, and when. */
      let held: Array<[string, number]> | null = null

      ws.onopen = () => {
        setConnectionStatus('connected')
        attemptRef.current = 0
      }

      function receive(text: string, receivedAt: number) {
        try {
          const data = JSON.parse(text) as MetricsSnapshot
          // Keep the events of a snapshot that has not been ingested yet.
          const dropped = pendingRef.current?.gpu_events
          if (dropped?.length) data.gpu_events = [...dropped, ...(data.gpu_events ?? [])].slice(-100)

          // A hidden page should not re-render: note that it skipped a
          // snapshot, and keep the newest for its events.
          if (document.hidden) {
            pendingRef.current = data
            return
          }
          pendingRef.current = null
          store.ingest(data, receivedAt)
          setIsStale(false)
        } catch { /* ignore parse errors */ }
      }

      ws.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
        lastMessageTime.current = Date.now()
        const receivedAt = performance.now()
        if (typeof event.data !== 'string') {
          // The history holds what a hidden tab skipped, events included.
          pendingRef.current = null
          held = []
          void unpackHistory(event.data)
            .then((history) => store.backfill(history))
            .catch(() => { /* charts fill live instead */ })
            .finally(() => {
              const live = held ?? []
              held = null
              for (const [text, at] of live) receive(text, at)
            })
          return
        }
        if (held) held.push([event.data, receivedAt])
        else receive(event.data, receivedAt)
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
      const ws = wsRef.current
      // Its close event comes later, and would dial again for nobody.
      if (ws) ws.onclose = null
      ws?.close()
      if (reconnectTimeout.current) clearTimeout(reconnectTimeout.current)
    }
  }, [store, feedPath])

  // The watchdog: the data path is receipt-driven (above), so this timer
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

    // A tab visible again after it skipped snapshots redials: the history
    // after the newest snapshot it holds fills the skipped span, where
    // ingesting the newest alone would draw one straight segment across it.
    // A backend without history sends live snapshots only, and the first
    // takes the skipped events with it. No socket means a redial is already
    // due, and its history does the same.
    function onVisible() {
      const ws = wsRef.current
      if (document.hidden || !pendingRef.current || !ws) return
      ws.onclose = null
      ws.onmessage = null
      ws.close()
      connectRef.current()
    }

    const id = setInterval(watchdog, 2000)
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [connectionStatus, store])

  return { connectionStatus, isStale }
}
