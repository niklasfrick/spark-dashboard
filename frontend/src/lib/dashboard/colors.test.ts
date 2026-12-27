import { describe, expect, it } from 'vitest'
import { DEFAULT_PRESET, PRESET_IDS } from '@/lib/color/presets'
import {
  changeColors,
  colorLevel,
  sameColors,
  setSeriesColor,
  setSlotColor,
  type DashboardColors,
} from './colors'
import {
  DASHBOARD_SCHEMA_VERSION,
  parseDashboardDocument,
  serializeDashboardDocument,
  type DashboardDocument,
} from './schema'

const OTHER_PRESET = PRESET_IDS.find((id) => id !== DEFAULT_PRESET)!

const PANEL = {
  id: 'latency',
  type: 'engine-latency',
  geometry: { x: 0, y: 0, w: 6, h: 3 },
  binding: { kind: 'follow' },
  window: '5m',
}

/** A stored document with these colors, as this build reads it. */
function read(colors: unknown, panelColors?: unknown): DashboardDocument {
  const document = parseDashboardDocument({
    version: DASHBOARD_SCHEMA_VERSION,
    colors,
    pages: [{ id: 'p', name: 'P', panels: [{ ...PANEL, colors: panelColors }] }],
  })
  return document!
}

/** The same document after a save by this build. */
const saved = (document: DashboardDocument) => JSON.parse(serializeDashboardDocument(document))

describe('the stored colors', () => {
  const colors = {
    preset: OTHER_PRESET,
    ground: '#AABBCC',
    accent: '#1C45C2',
    slots: { 1: '#123456', 8: '#654321' },
    series: { 'cpu-cores.*': 4, 'engine-latency.queue': '#0A8F6C' },
  }
  const panelColors = { queue: 2, ttft: '#B95A93' }

  it('come back from a save byte for byte', () => {
    const document = read(colors, panelColors)
    expect(document.colors).toEqual(colors)
    expect(document.pages[0].panels[0].colors).toEqual(panelColors)
    const text = serializeDashboardDocument(document)
    expect(JSON.stringify(JSON.parse(text).colors)).toBe(JSON.stringify(colors))
    expect(serializeDashboardDocument(parseDashboardDocument(JSON.parse(text))!)).toBe(text)
  })

  it('lose a bad entry alone', () => {
    const bad = {
      preset: 'from-a-later-build',
      ground: 'blue',
      accent: '#1c45c2',
      slots: { 1: '#12345', 2: '#123456', 9: '#123456' },
      series: { 'engine-latency.queue': 9, 'engine-latency.ttft': 3, 'engine-latency.itl': null },
    }
    expect(read(bad).colors).toEqual({
      preset: DEFAULT_PRESET,
      accent: '#1C45C2',
      slots: { 2: '#123456' },
      series: { 'engine-latency.ttft': 3 },
    })
    const [panel] = read(undefined, { queue: 'red', ttft: 3, itl: 1.5 }).pages[0].panels
    expect(panel).toMatchObject({ id: 'latency', colors: { ttft: 3 } })
  })

  it.each([undefined, null, 'linen', [], 7, {}, { preset: DEFAULT_PRESET, slots: {}, series: [] }])(
    'are the default when they are %o, and then nothing is written',
    (raw) => {
      const document = read(raw, raw)
      expect(document).not.toHaveProperty('colors')
      expect(document.pages[0].panels[0]).not.toHaveProperty('colors')
      expect(saved(document)).not.toHaveProperty('colors')
      expect(saved(document).pages[0].panels[0]).not.toHaveProperty('colors')
    },
  )

  it('keep a color for a series this build does not know', () => {
    const later = { preset: DEFAULT_PRESET, series: { 'gpu-voltage.now': 3 } }
    expect(saved(read(later, { p42: 5 })).colors).toEqual(later)
    expect(saved(read(later, { p42: 5 })).pages[0].panels[0].colors).toEqual({ p42: 5 })
  })
})

describe('changing the colors of the dashboard', () => {
  it('keeps the other choices, and goes back one by one', () => {
    let colors: DashboardColors | undefined = changeColors(undefined, { ground: '#AABBCC' })
    colors = setSlotColor(colors, 3, '#123456')
    colors = changeColors(colors, { preset: OTHER_PRESET })
    expect(colors).toEqual({
      preset: OTHER_PRESET,
      ground: '#AABBCC',
      slots: { 3: '#123456' },
    })
    colors = setSlotColor(colors, 3, undefined)
    colors = changeColors(colors, { ground: undefined, preset: DEFAULT_PRESET })
    expect(colors).toEqual({ preset: DEFAULT_PRESET })
    expect(sameColors(colors, undefined)).toBe(true)
  })

  it('writes equal choices alike, in whatever order they were made', () => {
    const [queue, ttft] = [
      ['engine-latency', 'queue', 2],
      ['engine-latency', 'ttft', 5],
    ] as const
    const one = setSeriesColor(setSeriesColor(undefined, ...queue), ...ttft)
    const other = setSeriesColor(setSeriesColor(undefined, ...ttft), ...queue)
    expect(sameColors(one, other)).toBe(true)
    expect(sameColors(one, setSeriesColor(undefined, ...queue))).toBe(false)
  })

  it('colors every core at once', () => {
    const colors = setSeriesColor(undefined, 'cpu-cores', 'core:3', 7)
    expect(colorLevel(colors, { type: 'cpu-cores' }, 'core:12')).toBe('everywhere')
    expect(colors.series).toEqual({ 'cpu-cores.*': 7 })
  })
})
