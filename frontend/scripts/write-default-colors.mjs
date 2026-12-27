// Writes the default color preset where it has to be before any script runs:
// the stylesheet, and the browser's own bars in index.html.
//
//   npm run colors
//
// To be run after every change to src/lib/color/presets.json. A test compares.
import { readFileSync, writeFileSync } from 'node:fs'

const at = (path) => new URL(`../${path}`, import.meta.url)
const { default: id, alarm, presets } = JSON.parse(
  readFileSync(at('src/lib/color/presets.json'), 'utf8'),
)

const rule = (selector, theme) => {
  const tokens = { ...presets[id][theme], ...alarm[theme] }
  const lines = Object.entries(tokens)
    .filter(([name]) => name !== 'slots')
    .map(([name, color]) => `  --${name}: ${color};`)
  return `${selector} {\n${lines.join('\n')}\n}\n`
}
writeFileSync(
  at('src/default-colors.css'),
  `/* Written by scripts/write-default-colors.mjs. */\n${rule(':root', 'day')}\n${rule("[data-theme='night']", 'night')}`,
)

const { day, night } = presets[id]
const html = readFileSync(at('index.html'), 'utf8')
writeFileSync(
  at('index.html'),
  html.replace(/PAGE = \{.*\}/, `PAGE = { day: '${day.page}', night: '${night.page}' }`),
)
