import { describe, expect, it } from 'vitest'
import { contrast, difference, fitColor, onColor, parseHex, tintGround, toLch } from './oklch'

describe('parseHex', () => {
  it('takes #RRGGBB in either case, and spaces around it', () => {
    expect(parseHex('#0a8F6c')).toBe('#0A8F6C')
    expect(parseHex(' #0A8F6C\n')).toBe('#0A8F6C')
  })

  it.each(['0A8F6C', '#0A8', '#0A8F6CFF', '#0A8F6G', 'teal', '', 7, null, undefined, {}])(
    'takes no %o',
    (raw) => expect(parseHex(raw)).toBeUndefined(),
  )
})

describe('contrast and difference', () => {
  it('span black to white', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21)
    expect(contrast('#FFFFFF', '#FFFFFF')).toBe(1)
    expect(difference('#000000', '#FFFFFF')).toBeCloseTo(100)
    expect(difference('#123456', '#123456')).toBe(0)
  })
})

describe('fitColor', () => {
  it('uses a readable color as it was chosen', () => {
    expect(fitColor('#1C45C2', ['#FFFFFF'], 'day')).toEqual({ color: '#1C45C2', adjusted: false })
  })

  it.each([
    ['day', '#FFD60A', '#FFFFFF'],
    ['night', '#4B0082', '#202020'],
  ] as const)('moves only the lightness of any other, by %s', (theme, chosen, ground) => {
    const { color, adjusted } = fitColor(chosen, [ground], theme)

    expect(adjusted).toBe(true)
    expect(contrast(color, ground)).toBeGreaterThanOrEqual(3)
    // No further than it takes.
    expect(contrast(color, ground)).toBeLessThan(3.2)
    expect(Math.abs(toLch(color).hue - toLch(chosen).hue)).toBeLessThan(2)
  })

  it('has an answer for a color without a hue', () => {
    expect(contrast(fitColor('#FFFFFF', ['#FFFFFF'], 'day').color, '#FFFFFF')).toBeGreaterThan(3)
    expect(contrast(fitColor('#000000', ['#000000'], 'night').color, '#000000')).toBeGreaterThan(3)
  })
})

describe('tintGround', () => {
  it('takes the hue of what is drawn, and stays as light as it was', () => {
    const tinted = toLch(tintGround('#E0E0E0', '#1C45C2', 0.03, 'day'))
    expect(tinted.lightness).toBeCloseTo(toLch('#E0E0E0').lightness, 2)
    expect(Math.abs(tinted.hue - toLch('#1C45C2').hue)).toBeLessThan(5)
    expect(tinted.chroma).toBeCloseTo(0.03, 2)
  })

  it('takes nothing from a gray, whose hue is noise', () => {
    expect(tintGround('#E0E0E0', '#808182', 0.03, 'day')).toBe('#E0E0E0')
  })

  it.each([
    ['#FC6645', 'orange-brown', 60],
    ['#FF0000', 'orange-brown', 60],
    ['#F462A4', 'plum', 320],
    ['#DC7C93', 'plum', 320],
    ['#CE7CC7', 'plum', 320],
  ] as const)('is no dark red by night: %s gives %s', (color, _name, hue) => {
    const tinted = toLch(tintGround('#33271F', color, 0.05, 'night'))
    expect(Math.abs(tinted.hue - hue)).toBeLessThan(3)
    // By day a light ground in the same hue is peach or rose, and stays.
    const byDay = toLch(tintGround('#ECD9C5', color, 0.04, 'day')).hue
    expect(Math.abs(byDay - toLch(color).hue)).toBeLessThan(3)
  })
})

describe('onColor', () => {
  it('writes in whichever reads better', () => {
    expect(onColor('#FFD60A')).toBe('#000000')
    expect(onColor('#1C1C8C')).toBe('#FFFFFF')
  })
})
