import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  EVENTS_SERIES,
  MetricsHistoryStore,
  requestsSeries,
  type DataPoint,
} from '@/lib/metricsHistoryStore'
import { useHeldWhileFrozen, useLiveMotion } from './useLiveMotion'
import { DEFAULT_TIME_WINDOW } from '@/lib/dashboard/schema'
import type { LiveClock } from '@/lib/liveClock'
import type { TimeWindow } from '@/types/events'
import type { GpuEventData, InferenceRequestData, MetricsSnapshot } from '@/types/metrics'

/**
 * The metrics history store, provided through context rather than a module
 * singleton so every test (and any future second root) gets its own instance.
 * The store itself lives outside React — see `MetricsHistoryStore`.
 *
 * Exported only for `MetricsStoreProvider`, which lives in its own file
 * because a component and hooks cannot share one without breaking fast
 * refresh; read the store through `useMetricsStore`.
 */
export const MetricsStoreContext = createContext<MetricsHistoryStore | null>(null)

export function useMetricsStore(): MetricsHistoryStore {
  const store = useContext(MetricsStoreContext)
  if (!store) {
    throw new Error('useMetricsStore requires a <MetricsStoreProvider> above it')
  }
  return store
}

/**
 * One chart series over the given time window, re-rendering only when that
 * series gains data. This is the subscription a panel uses: a snapshot that
 * changes other series does not touch this component.
 *
 * Frozen while a page is being edited: ingestion carries on filling the ring
 * buffers, and the panel simply keeps drawing the window it had. Freezing the
 * reader rather than the writer is what leaves no gap in the history once the
 * operator saves and the dashboard starts moving again.
 */
export function useMetricSeries(
  series: string,
  window: TimeWindow = DEFAULT_TIME_WINDOW,
): DataPoint[] {
  const store = useMetricsStore()
  const version = useSeriesVersion(series)
  const data = useMemo(() => {
    void version // the series changed; re-read the window
    return store.getChartData(series, window)
  }, [store, series, window, version])
  return useHeldWhileFrozen(data)
}

/**
 * Several chart series over one window, one array per key in the keys' order.
 * The arrays are the same ones until any of the series gains data. Subscribed
 * and frozen on the same terms as `useMetricSeries`, except that asking for
 * other series or another window while frozen reads those once and holds them:
 * the panel settings change both during an edit.
 */
export function useMetricSeriesSet(keys: readonly string[], window: TimeWindow): DataPoint[][] {
  const store = useMetricsStore()
  const live = useLiveMotion()
  // The keys by value: a caller reads them off its panel, anew on every render.
  const joined = JSON.stringify(keys)
  const series = useMemo(() => JSON.parse(joined) as string[], [joined])
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!live) return noop
      const stops = series.map((key) => store.subscribe(key, listener))
      return () => stops.forEach((stop) => stop())
    },
    [store, series, live],
  )
  const getVersion = useCallback(
    () => series.map((key) => store.seriesVersion(key)).join(),
    [store, series],
  )
  const versions = useSyncExternalStore(subscribe, getVersion)
  const data = useMemo(() => {
    void versions // one of the series changed; re-read the window
    return series.map((key) => store.getChartData(key, window))
  }, [store, series, window, versions])

  const [held, setHeld] = useState({ live, joined, window, data })
  if (held.live !== live || held.joined !== joined || held.window !== window) {
    setHeld({ live, joined, window, data })
    return data
  }
  return live ? data : held.data
}

/**
 * The GPU events in the given window, re-rendering only when an event lands.
 *
 * Events are a discrete list rather than a series, so they cannot come through
 * `useMetricSeries` — but they are subscribed and frozen on exactly the same
 * terms, because a panel showing them is a panel like any other.
 */
export function useGpuEvents(window: TimeWindow = DEFAULT_TIME_WINDOW): GpuEventData[] {
  const store = useMetricsStore()
  const version = useSeriesVersion(EVENTS_SERIES)
  const events = useMemo(() => {
    void version // an event landed; re-read the window
    return store.getEvents(window)
  }, [store, window, version])
  return useHeldWhileFrozen(events)
}

/**
 * One engine's finished requests in the given window, on the same terms as
 * `useGpuEvents`. `key` is an engine key as produced by `engineKey()`; omit it
 * for every engine's requests.
 */
export function useInferenceRequests(
  key?: string,
  window: TimeWindow = DEFAULT_TIME_WINDOW,
): InferenceRequestData[] {
  const store = useMetricsStore()
  const series = requestsSeries(key)
  const version = useSeriesVersion(series)
  const requests = useMemo(() => {
    void version // a request landed; re-read the window
    return store.getRequests(key, window)
  }, [store, key, window, version])
  return useHeldWhileFrozen(requests)
}

/**
 * The version counter of one series, subscribed for as long as the dashboard
 * is moving. The half of `useMetricSeries` that the event and request lists
 * share with it — they differ only in what they read once it changes.
 */
function useSeriesVersion(series: string): number {
  const store = useMetricsStore()
  const live = useLiveMotion()
  const subscribe = useCallback(
    (listener: () => void) => (live ? store.subscribe(series, listener) : noop),
    [store, series, live],
  )
  const getVersion = useCallback(() => store.seriesVersion(series), [store, series])
  return useSyncExternalStore(subscribe, getVersion)
}

/**
 * The most recent snapshot, re-rendering on every ingest. This is the
 * subscription for a panel's *current-value* display — a gauge, a rate pair, a
 * segment split — which needs more of the snapshot than any one series holds
 * and legitimately changes every second. Null until the first snapshot lands.
 *
 * Frozen while a page is being edited, for the same reason and in the same way
 * as a series.
 */
export function useLatestSnapshot(): MetricsSnapshot | null {
  const store = useMetricsStore()
  const live = useLiveMotion()
  const subscribe = useCallback(
    (listener: () => void) => (live ? store.subscribeAll(listener) : noop),
    [store, live],
  )
  const getVersion = useCallback(() => store.ingestVersion(), [store])
  useSyncExternalStore(subscribe, getVersion)
  return useHeldWhileFrozen(store.latest())
}

/**
 * Where a chart's time axis ends when it renders, and the clock it scrolls on
 * between renders. The axis ends at the page's newest sample, never one
 * series' own, so a series that stopped gaining data slides out of view
 * instead of stretching to fill its chart. A scrolling chart ends it where the
 * clock put "now" when that sample landed; a stepping one, at the sample.
 *
 * Re-renders on every ingest, and is frozen while a page is being edited like
 * the series the charts draw. Both are null outside a store (a chart rendered
 * on its own); the axis end is also null before the first snapshot.
 */
export function useChartClock(scrolling: boolean): {
  clock: LiveClock | null
  axisEnd: number | null
} {
  const store = useContext(MetricsStoreContext)
  const live = useLiveMotion()
  const subscribe = useCallback(
    (listener: () => void) => (store && live ? store.subscribeAll(listener) : noop),
    [store, live],
  )
  const getAxisEnd = useCallback(() => {
    if (!store) return null
    return scrolling ? store.clock.settledAxisEnd() : (store.latest()?.timestamp_ms ?? null)
  }, [store, scrolling])
  const axisEnd = useHeldWhileFrozen(useSyncExternalStore(subscribe, getAxisEnd))
  return { clock: store?.clock ?? null, axisEnd }
}

/** Unsubscribing from a store that is not being listened to. */
function noop(): void {}
