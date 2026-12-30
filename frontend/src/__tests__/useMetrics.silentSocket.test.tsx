import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useMetrics } from '../hooks/useMetrics'
import { MetricsHistoryStore } from '../lib/metricsHistoryStore'
import { snapshotAt } from '../test/snapshot'
import { MockWebSocket, substituteWebSocket } from '../test/websocket'

substituteWebSocket()

const frame = (ts: number) => JSON.stringify(snapshotAt(ts))

describe('useMetrics on a live socket', () => {
  beforeEach(() => {
    MockWebSocket.instances = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('ingests each received snapshot without waiting for the timer', () => {
    const store = new MetricsHistoryStore()
    renderHook(() => useMetrics(store))
    const socket = MockWebSocket.instances[0]
    act(() => {
      socket.connect()
      socket.receive(frame(1000))
    })
    expect(store.latest()?.timestamp_ms).toBe(1000) // no advanceTimers
    act(() => socket.receive(frame(2000)))
    expect(store.latest()?.timestamp_ms).toBe(2000)
  })

  it('marks the feed stale after 5 s of silence and clears it on the next snapshot', () => {
    const store = new MetricsHistoryStore()
    const { result } = renderHook(() => useMetrics(store))
    const socket = MockWebSocket.instances[0]
    act(() => {
      socket.connect()
      socket.receive(frame(1000))
    })

    // Under the 5 s threshold the watchdog leaves the badge alone.
    act(() => vi.advanceTimersByTime(4000))
    expect(result.current.isStale).toBe(false)

    act(() => vi.advanceTimersByTime(2000))
    expect(result.current.isStale).toBe(true)

    act(() => socket.receive(frame(20000)))
    expect(result.current.isStale).toBe(false)
  })
})

describe('useMetrics on a socket that goes silent without closing', () => {
  beforeEach(() => {
    MockWebSocket.instances = []
    MockWebSocket.deferCloseEvents = true
    vi.useFakeTimers()
  })

  afterEach(() => {
    MockWebSocket.flushCloseEvents()
    MockWebSocket.deferCloseEvents = false
    vi.useRealTimers()
  })

  it('dials no more once nothing shows the feed', () => {
    const store = new MetricsHistoryStore()
    const { unmount } = renderHook(() => useMetrics(store))
    act(() => MockWebSocket.instances[0].connect())

    unmount()
    MockWebSocket.flushCloseEvents()
    vi.advanceTimersByTime(60_000)

    expect(MockWebSocket.instances).toHaveLength(1)
    expect(MockWebSocket.instances[0].readyState).toBe(3)
  })

  it('drops the dead socket and dials exactly one new one', () => {
    const store = new MetricsHistoryStore()
    const { result } = renderHook(() => useMetrics(store))
    const first = MockWebSocket.instances[0]
    act(() => {
      first.connect()
      first.receive(frame(1))
    })

    act(() => vi.advanceTimersByTime(16000))

    expect(first.readyState).toBe(3)
    expect(MockWebSocket.instances).toHaveLength(2)
    expect(result.current.connectionStatus).toBe('reconnecting')

    // The old socket's late close event must not schedule a second reconnect.
    act(() => {
      MockWebSocket.flushCloseEvents()
      vi.advanceTimersByTime(10000)
    })
    expect(MockWebSocket.instances).toHaveLength(2)

    act(() => MockWebSocket.instances[1].connect())
    expect(result.current.connectionStatus).toBe('connected')
  })

  it('leaves a socket alone while messages keep arriving', () => {
    const store = new MetricsHistoryStore()
    renderHook(() => useMetrics(store))
    const socket = MockWebSocket.instances[0]
    act(() => socket.connect())

    for (let i = 1; i <= 60; i++) {
      act(() => {
        socket.receive(frame(i * 1000))
        vi.advanceTimersByTime(1000)
      })
    }

    expect(MockWebSocket.instances).toHaveLength(1)
    expect(socket.readyState).toBe(1)
  })
})
