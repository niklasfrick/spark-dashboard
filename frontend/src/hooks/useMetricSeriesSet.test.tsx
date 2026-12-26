import type { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { MetricsHistoryStore } from '@/lib/metricsHistoryStore'
import { snapshotAt } from '@/test/snapshot'
import type { TimeWindow } from '@/types/events'
import { LiveMotionContext } from './useLiveMotion'
import { MetricsStoreContext, useMetricSeriesSet } from './useMetricsStore'

const T0 = 1_700_000_000_000

function setup(initial: { keys: string[]; window?: TimeWindow }) {
  const store = new MetricsHistoryStore()
  const land = (i: number) => store.ingest(snapshotAt(T0 + i * 1000, i))
  for (let i = 0; i < 400; i++) land(i)
  const motion = { live: true }
  const hook = renderHook(
    ({ keys, window = '5m' }: { keys: string[]; window?: TimeWindow }) =>
      useMetricSeriesSet(keys, window),
    {
      initialProps: initial,
      wrapper: ({ children }: { children: ReactNode }) => (
        <MetricsStoreContext.Provider value={store}>
          <LiveMotionContext.Provider value={motion.live}>{children}</LiveMotionContext.Provider>
        </MetricsStoreContext.Provider>
      ),
    },
  )
  return { store, land, motion, ...hook }
}

const last = (data: { value: number }[]) => data[data.length - 1]?.value

it('reads one series per key, in the keys’ order, and an unknown one as empty', () => {
  const { result } = setup({ keys: ['gpuTemp', 'nothing', 'gpuUtil'] })
  expect(result.current.map(last)).toEqual([40, undefined, 399])
})

it('keeps its arrays through a render, and reads again when a sample lands', () => {
  const { result, rerender, land } = setup({ keys: ['gpuUtil'] })
  const before = result.current
  rerender({ keys: ['gpuUtil'] })
  expect(result.current).toBe(before)

  act(() => land(400))
  expect(last(result.current[0])).toBe(400)
})

it('holds while the page is edited, and still follows the panel’s settings', () => {
  const { result, rerender, land, motion } = setup({ keys: ['gpuUtil'] })
  motion.live = false
  rerender({ keys: ['gpuUtil'] })
  act(() => land(400))
  rerender({ keys: ['gpuUtil'] })
  expect(last(result.current[0])).toBe(399)

  rerender({ keys: ['gpuUtil', 'gpuTemp'], window: '10m' })
  const read = result.current
  expect(read).toHaveLength(2)
  expect(read[0].length).toBeGreaterThan(320)

  act(() => land(401))
  rerender({ keys: ['gpuUtil', 'gpuTemp'], window: '10m' })
  expect(result.current).toBe(read)
})
