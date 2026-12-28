import { describe, expect, it } from 'vitest'
import type { DashboardColors } from '@/lib/dashboard/colors'
import type { Hex } from './oklch'
import { accentNotes, seriesNotes, slotNotes } from './notes'
import { DEFAULT_PRESET, PRESET_IDS, SLOTS } from './presets'
import { resolveTheme } from './resolve'

const DARKENED = 'Darkened for Day, so a line stays readable on its plot.'
const LIGHTENED = 'Lightened for Night, so a line stays readable on its plot.'
const NEAR_CRIT = 'Close to the critical red. An alarm still shows by its plate, icon and words.'
const NEAR_WARN = 'Close to the warning amber. An alarm still shows by its plate, icon and words.'
const BOTH = 'Darkened for Day and lightened for Night, so a line stays readable on its plot.'

const latency = { type: 'engine-latency' }
const own = (over: Partial<DashboardColors>): DashboardColors => ({ preset: DEFAULT_PRESET, ...over })

describe('the notes on a color', () => {
  it('are none on what a preset ships', () => {
    for (const preset of PRESET_IDS) {
      for (const slot of SLOTS) {
        // A gray preset leans on names, and may be moved without a word.
        expect(slotNotes({ preset }, slot).filter((note) => note.includes('Close'))).toEqual([])
      }
      expect(accentNotes({ preset })).toEqual([])
    }
    for (const id of ['ttft', 'queue', 'itl', 'tpot', 'e2e', 'batch']) {
      expect(seriesNotes(undefined, latency, id)).toEqual([])
    }
  })

  it('say when it had to be darkened or lightened', () => {
    expect(seriesNotes(undefined, { ...latency, colors: { queue: '#FFFF00' } }, 'queue')).toContain(
      DARKENED,
    )
    expect(slotNotes(own({ slots: { 3: '#101060' } }), 3)).toEqual([LIGHTENED])
    expect(accentNotes(own({ accent: '#FFFF00' }))[0]).toBe(
      'Darkened for Day, so the words on it stay readable.',
    )
  })

  it('say when it looks like an alarm', () => {
    const picked = (color: '#C0142C' | '#EFA000') => ({ ...latency, colors: { queue: color } })
    expect(seriesNotes(undefined, picked('#C0142C'), 'queue')).toContain(NEAR_CRIT)
    expect(seriesNotes(undefined, picked('#EFA000'), 'queue')).toContain(NEAR_WARN)
    expect(slotNotes(own({ slots: { 1: '#C0142C' } }), 1)).toContain(NEAR_CRIT)
  })

  it('say that an accent that looks like an alarm is an edge, and in which theme', () => {
    const edge = (when = '') =>
      `Buttons and the current page have it as an edge${when}, so only an alarm is filled.`
    expect(accentNotes(own({ accent: '#C0142C' }))).toContain(
      `Close to the critical red. ${edge()}`,
    )
    // By day it is darkened to a brown.
    expect(accentNotes(own({ accent: '#EFA000' }))).toContain(
      `Close to the warning amber. ${edge(' by night')}`,
    )
    // What is said is what is worn.
    for (const accent of ['#C0142C', '#EFA000', '#FF8800', '#006191'] as const) {
      const worn = (['day', 'night'] as const).some(
        (theme) => resolveTheme(own({ accent }), theme).accentAsEdge,
      )
      expect(accentNotes(own({ accent })).some((note) => note.includes('Close')), accent).toBe(worn)
    }
  })

  it('say nothing of alarms where the color is one of the eight', () => {
    // Also where the operator made it: it was said when they did.
    const colors = own({ slots: { 1: '#C0142C' } })
    const picked = { ...latency, colors: { queue: 1 as const } }
    expect(seriesNotes(colors, picked, 'queue')).not.toContain(NEAR_CRIT)
    expect(seriesNotes(colors, latency, 'ttft')).not.toContain(NEAR_CRIT)
  })

  it('are two at the most: what was changed, then the nearer alarm, then the neighbors', () => {
    const notes = (color: Hex, colors?: DashboardColors) =>
      seriesNotes(colors, { ...latency, colors: { queue: color, ttft: color } }, 'queue')
    // Both of these are close to both alarms.
    expect(notes('#D04010')).toEqual([LIGHTENED, NEAR_CRIT])
    expect(notes('#D07010')).toEqual([DARKENED, NEAR_WARN])
    // The default's grounds are too far apart for a color to need both.
    expect(notes('#FF0000', own({ preset: 'terra' }))).toEqual([BOTH, NEAR_CRIT])
    expect(notes('#101060')).toEqual([LIGHTENED, 'Hard to tell from TTFT or TPOT in this panel.'])
  })

  it('name the series it is hard to tell from, of those the panel shows', () => {
    const [navy, green] = ['#101060', '#00B000'] as const
    const colors = { ttft: navy, queue: navy, e2e: navy, itl: green }
    const note = (...series: string[]) =>
      seriesNotes(undefined, { ...latency, colors, series }, 'queue').filter((text) =>
        text.startsWith('Hard'),
      )
    expect(note('ttft', 'queue', 'e2e')).toEqual(['Hard to tell from TTFT or E2E in this panel.'])
    expect(note('ttft', 'queue', 'itl')).toEqual(['Hard to tell from TTFT in this panel.'])
    expect(note('queue', 'itl')).toEqual([])
  })
})
