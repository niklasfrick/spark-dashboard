/** The arithmetic of colors, in OKLCH: its lightness, chroma and hue are close
 *  to what an eye sees, so one can be held while another moves. */

/** `#RRGGBB`, upper case. */
export type Hex = `#${string}`
export type Theme = 'day' | 'night'

type Triple = readonly [number, number, number]

/** What someone typed or stored, as a color. Undefined when it is none. */
export function parseHex(raw: unknown): Hex | undefined {
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  return /^#[0-9a-f]{6}$/i.test(text) ? (text.toUpperCase() as Hex) : undefined
}

/** The channels as light, 0 to 1. */
export function toLinear(color: Hex): Triple {
  const channel = (at: number) => {
    const c = parseInt(color.slice(at, at + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return [channel(1), channel(3), channel(5)]
}

export function fromLinear(light: Triple): Hex {
  const channels = light.map((raw) => {
    const c = Math.max(0, Math.min(1, raw))
    const coded = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
    return Math.round(coded * 255).toString(16).padStart(2, '0')
  })
  return `#${channels.join('').toUpperCase()}`
}

function toOklab(color: Hex): Triple {
  const [r, g, b] = toLinear(color)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function oklabToLinear([L, a, b]: Triple): Triple {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

export interface Lch {
  /** 0 is black, 1 is white. */
  lightness: number
  /** 0 is gray. */
  chroma: number
  /** Degrees. Noise where the chroma is near 0. */
  hue: number
}

export function toLch(color: Hex): Lch {
  const [lightness, a, b] = toOklab(color)
  const hue = (Math.atan2(b, a) * 180) / Math.PI
  return { lightness, chroma: Math.hypot(a, b), hue: (hue + 360) % 360 }
}

/** A color no screen can show gives up chroma, and keeps lightness and hue. */
export function fromLch({ lightness, chroma, hue }: Lch): Hex {
  const angle = (hue * Math.PI) / 180
  for (let c = chroma; c > 0; c -= 0.002) {
    const light = oklabToLinear([lightness, c * Math.cos(angle), c * Math.sin(angle)])
    if (light.every((channel) => channel >= -0.0005 && channel <= 1.0005)) return fromLinear(light)
  }
  return fromLinear(oklabToLinear([lightness, 0, 0]))
}

/** From `a` to `b`, `share` of the way. */
export function mix(a: Hex, b: Hex, share: number): Hex {
  const [from, to] = [toOklab(a), toOklab(b)]
  const at = (i: 0 | 1 | 2) => from[i] + (to[i] - from[i]) * share
  return fromLinear(oklabToLinear([at(0), at(1), at(2)]))
}

/** WCAG contrast, 1 to 21. */
export function contrast(a: Hex, b: Hex): number {
  const luminance = (color: Hex) => {
    const [r, g, b] = toLinear(color)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [dark, bright] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (bright + 0.05) / (dark + 0.05)
}

/** How far apart two colors look: their distance in OKLab, times 100. */
export function difference(a: Hex, b: Hex): number {
  const [from, to] = [toOklab(a), toOklab(b)]
  return 100 * Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2])
}

/**
 * A chosen color with a contrast of at least `min` on every one of `grounds`.
 * One that has it is used as chosen. Any other keeps its hue, and is darkened by
 * day or lightened by night no further than it takes.
 */
export function fitColor(
  chosen: Hex,
  grounds: readonly Hex[],
  theme: Theme,
  min = 3,
): { color: Hex; adjusted: boolean } {
  const reads = (color: Hex) => grounds.every((ground) => contrast(color, ground) >= min)
  if (reads(chosen)) return { color: chosen, adjusted: false }

  const { lightness, ...rest } = toLch(chosen)
  const step = theme === 'day' ? -0.005 : 0.005
  for (let l = lightness + step; l > 0 && l < 1; l += step) {
    const color = fromLch({ lightness: l, ...rest })
    if (reads(color)) return { color, adjusted: true }
  }
  return { color: theme === 'day' ? '#000000' : '#FFFFFF', adjusted: true }
}

/** Below this a color is a gray, and its hue is noise. */
const GRAY = 0.03

/** A ground in the hue of what is drawn on it, as light as it was. A gray has no
 *  hue to give. */
export function tintGround(ground: Hex, color: Hex, chroma: number, theme: Theme): Hex {
  const drawn = toLch(color)
  if (chroma === 0 || drawn.chroma < GRAY) return ground
  const hue = theme === 'night' ? clearOfRed(drawn.hue) : drawn.hue
  return fromLch({ lightness: toLch(ground).lightness, chroma, hue })
}

/** A dark ground from pink over red to orange is dark red, and looks like
 *  trouble. It goes to the nearer end instead: plum or orange-brown. */
function clearOfRed(hue: number): number {
  const [plum, brown] = [320, 60]
  if (hue >= brown && hue <= plum) return hue
  return hue > 10 && hue < brown ? brown : plum
}

/** For words on a fill: black or white, whichever reads better. On any color one
 *  of the two has 4.5:1. */
export function onColor(fill: Hex): Hex {
  return contrast('#000000', fill) >= contrast('#FFFFFF', fill) ? '#000000' : '#FFFFFF'
}
