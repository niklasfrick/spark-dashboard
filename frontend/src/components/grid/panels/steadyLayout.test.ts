import { describe, expect, it } from 'vitest'
import { PANEL_DESCRIPTIONS, type DescribedPanelType } from '@/lib/dashboard/descriptions'
import { isTrendForm, offeredForms, shownSeries, type PanelForm } from '@/lib/dashboard/forms'
import { defaultPanelTitle } from '@/lib/dashboard/panels'
import { readingsFor, resolveReadings, type Described, type Reading, type SeriesReading } from '@/lib/dashboard/readings'
import { DEFAULT_SLO } from '@/lib/slo'
import { snapshotAt } from '@/test/snapshot'
import { rowNeeds, rowsLayout } from '@/components/charts/layout'
import { bodyBox, drawnForm, eachWidths, levelsLayout, panelDensity } from './mode'

// A panel that changes its form with its values is not read, it is looked for.

const GB = 1024 ** 3
const EVERYTHING = {
  ...snapshotAt(1000, 40),
  gpu: {
    ...snapshotAt(1000, 40).gpu,
    memory_total_bytes: 48 * GB,
    memory_used_bytes: 24 * GB,
    power_watts: 142,
    power_limit_watts: 240,
    clock_graphics_mhz: 2400,
    fan_speed_percent: 30,
    pcie_rx_bytes_per_sec: 10,
    pcie_tx_bytes_per_sec: 10,
  },
  cpu: {
    name: 'CPU',
    aggregate_percent: 25,
    per_core: Array.from({ length: 20 }, (_, id) => ({ id, usage_percent: 10 })),
  },
  memory: { ...snapshotAt(1000).memory, total_bytes: 122 * GB, used_bytes: 60 * GB, cached_bytes: 8 * GB },
}

/** The panel type on a source that reports everything it can show. */
function described(type: DescribedPanelType): Described {
  const description = PANEL_DESCRIPTIONS[type]
  const subject =
    description.source === 'gpu'
      ? { gpu: EVERYTHING.gpu, multiGpu: false }
      : description.source === 'host'
        ? EVERYTHING
        : {
            metric: () => 1,
            reports: () => true,
            historyKey: 'engine',
            statistic: 'avg',
            slo: DEFAULT_SLO,
            label: null,
            aggregate: false,
          }
  return { description, subject } as unknown as Described
}

const NUMBERS = [
  0, 0.04, 1, 9.94, 10, 99.6, 100, 999.6, 1023, 1024, 9_999, 59_990, 60_000, 999_999,
  2 ** 20 - 1, 2 ** 20, 999.9 * 2 ** 20, GB, 121.7 * GB,
]
const values: Reading[] = NUMBERS.map((value) => ({ state: 'value', value }))
const pending: Reading = { state: 'pending' }

/** What the series of a panel can read at one time: the same, each something
 *  else, and some or all of them nothing. */
function* moments(count: number): Generator<Reading[]> {
  for (const now of [...values, pending]) yield Array(count).fill(now)
  for (let k = 0; k < values.length; k += 3) {
    yield Array.from({ length: count }, (_, i) => values[(k + 5 * i) % values.length])
    yield Array.from({ length: count }, (_, i) => (i === k % count ? pending : values[k]))
  }
}

/** A value no higher than the full scale its series has. */
const within = (now: Reading, { max }: SeriesReading): Reading =>
  now.state === 'value' && max !== null ? { ...now, value: Math.min(now.value, max) } : now

/** The outer size of a panel of w x h cells, on a screen. */
const SCREENS = [
  [1280, 800],
  [1920, 1080],
]
const SIZES = SCREENS.flatMap(([width, height]) =>
  [1, 2, 3, 4, 6, 12].flatMap((w) =>
    [1, 2, 3, 4].map((h) => ({
      width: Math.round(((width - 10) / 12) * w - 6),
      height: Math.round(((height - 58) / 8) * h - 6),
    })),
  ),
)

/** All a panel decides before it draws: its form, and where everything goes. */
function layout(
  type: DescribedPanelType,
  chosen: PanelForm | undefined,
  readings: readonly SeriesReading[],
  box: { width: number; height: number },
): string {
  const { headed, counts, ...drawn } = drawnForm(
    defaultPanelTitle(type),
    chosen,
    PANEL_DESCRIPTIONS[type],
    readings,
    box,
  )
  const body = bodyBox(box, drawn.figures, drawn.figure)
  const plotted = readingsFor(drawn.form, readings)
  return JSON.stringify({
    ...drawn,
    body,
    counts: counts.map(({ id }) => id),
    headed: headed.length,
    each: drawn.figures === 'each' && eachWidths(headed, 20, panelDensity(box) === 'small'),
    rows: isTrendForm(drawn.form) && drawn.figures === 'none' && rowsLayout(body, rowNeeds(plotted), 0),
    levels: drawn.form === 'level' && plotted.length > 1 && levelsLayout(plotted, body, box),
  })
}

describe('the layout of a panel', () => {
  const types = Object.keys(PANEL_DESCRIPTIONS) as DescribedPanelType[]

  it.each(types)('of %s is one per form and size, whatever it reads', (type) => {
    for (const form of [undefined, ...offeredForms(type)]) {
      const readings = resolveReadings(described(type), shownSeries({ type, form }))
      // Hardware has a value or does not report one. It keeps nobody waiting.
      const waits = PANEL_DESCRIPTIONS[type].source === 'engine'
      const read = [...moments(readings.length)].filter(
        (nows) => waits || nows.every(({ state }) => state === 'value'),
      )
      for (const box of SIZES) {
        const layouts = new Set(
          read.map((nows) =>
            layout(type, form, readings.map((reading, i) => ({ ...reading, now: within(nows[i], reading) })), box),
          ),
        )
        expect([...layouts], `${form ?? 'auto'} in ${box.width} x ${box.height}`).toHaveLength(1)
      }
    }
  })
})
