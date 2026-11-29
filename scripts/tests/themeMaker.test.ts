// Theme maker: built themes are complete, readable, and share codes round-trip safely.
import assert from 'node:assert/strict'
import { THEMES, THEME_ORDER } from '../../src/entities/settings/themes'
import { buildTheme, checkSpec, decodeShare, encodeShare, modeOf, specFrom, type CustomThemeSpec } from '../../src/entities/settings/themeBuild'
import { contrast, hexToRgb } from '../../src/shared/lib/accent'

const keys = Object.keys(THEMES.default.vars).sort()

// Starting from each built-in theme gives a complete theme of the same mode.
for (const id of THEME_ORDER) {
  const spec: CustomThemeSpec = { id: 'x1', name: 'Test', ...specFrom(id) }
  const t = buildTheme(spec)
  assert.deepEqual(Object.keys(t.vars).sort(), keys, `${id}: same variables as the built-ins`)
  assert.equal(t.mode, THEMES[id].mode, `${id}: mode detected from the background`)
  assert.equal(t.id, 'custom:x1')
  for (const [k, v] of Object.entries(t.vars)) assert.ok(v && !v.includes('NaN') && !v.includes('undefined'), `${id} ${k} = ${v}`)
  // Muted text stays readable (fg-2 is for labels), and fg-3 stays visible.
  const base = hexToRgb(t.vars['--color-base']!)
  assert.ok(contrast(hexToRgb(t.vars['--color-fg-2']!), base) >= 4, `${id}: fg-2 readable`)
  assert.ok(contrast(hexToRgb(t.vars['--color-fg-3']!), base) >= 2, `${id}: fg-3 visible`)
  assert.deepEqual(checkSpec(spec), [], `${id}: built-in colours raise no warnings`)
}

// Text on accent: white or dark, whichever reads better.
const yellow = buildTheme({ id: 'y', name: 'Y', base: '#101010', sidebar: '#161616', panel: '#1c1c1c', text: '#f0f0f0', accent: '#f5d142', glow: null })
assert.notEqual(yellow.vars['--color-on-accent'], '#ffffff', 'dark text on a yellow accent')
const navy = buildTheme({ id: 'n', name: 'N', base: '#fafafa', sidebar: '#f0f0f0', panel: '#ffffff', text: '#222222', accent: '#1d3a8a', glow: '#ff88aa' })
assert.equal(navy.vars['--color-on-accent'], '#ffffff', 'white text on a navy accent')
assert.ok(navy.ambient.tint?.includes('255 136 170'), 'glow colour becomes the background tint')
assert.equal(modeOf('#7a7a7a'), 'dark')
assert.equal(modeOf('#c8c8c8'), 'light')

// Warnings for unreadable picks.
const bad: CustomThemeSpec = { id: 'b', name: 'Bad', base: '#202020', sidebar: '#202020', panel: '#202020', text: '#383838', accent: '#262626', glow: null }
assert.deepEqual(checkSpec(bad).map((w) => w.color).sort(), ['accent', 'panel', 'text'])

// Share codes.
const spec: CustomThemeSpec = { id: 'abc', name: 'Sunset Arcade ✨', base: '#1a1024', sidebar: '#221630', panel: '#2a1c3a', text: '#f4ecff', accent: '#ff7a59', glow: '#ff4fa3' }
const code = encodeShare(spec)
assert.ok(code.startsWith('stash-theme:') && code.length < 300, code)
const back = decodeShare(`  ${code}  `)!
assert.deepEqual(back, { name: spec.name, base: spec.base, sidebar: spec.sidebar, panel: spec.panel, text: spec.text, accent: spec.accent, glow: spec.glow })
assert.equal(decodeShare('hello'), null)
assert.equal(decodeShare('stash-theme:!!!'), null)
const evil = 'stash-theme:' + Buffer.from(JSON.stringify({ v: 1, n: 'x', b: 'red;background:url(x)', s: '#000000', p: '#000000', t: '#ffffff', a: '#ffffff' })).toString('base64')
assert.equal(decodeShare(evil), null, 'only plain #rrggbb colours are accepted')
const longName = decodeShare(encodeShare({ ...spec, name: 'x'.repeat(80) + '\u0007' }))!
assert.equal(longName.name.length, 28, 'names are trimmed')

console.log(`themeMaker: ${THEME_ORDER.length} starting points, warnings and share codes OK`)

// "Surprise me" palettes are always readable.
import { randomColors } from '../../src/entities/settings/themeBuild'
let seed = 7
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
for (let i = 0; i < 300; i++) {
  const s = { id: 'r', name: 'R', ...randomColors(rand) }
  assert.deepEqual(checkSpec(s), [], `random palette ${i}: ${JSON.stringify(s)}`)
  buildTheme(s)
}
console.log('themeMaker: 300 random palettes all readable')
