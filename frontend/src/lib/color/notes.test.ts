import { describe, expect, it } from 'vitest'
import type { DashboardColors } from '@/lib/dashboard/colors'
import { accentNotes, seriesNotes, slotNotes } from './notes'
import { DEFAULT_PRESET, PRESET_IDS, SLOTS } from './presets'

const DARKENED = 'Darkened for Day, so a line stays readable on its plot.'
const LIGHTENED = 'Lightened for Night, so a line stays readable on its plot.'
const NEAR_CRIT = 'Close to the critical red. An alarm still shows by its plate, icon and words.'
const NEAR_WARN = 'Close to the warning amber. An alarm still shows by its plate, icon and words.'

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
    expect(accentNotes(own({ accent: '#C0142C' }))).toContain(NEAR_CRIT)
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
