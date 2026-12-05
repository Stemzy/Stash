// Artwork accent: every cover colour, in every theme, gives a readable accent.
import assert from 'node:assert/strict'
import { colourfulShare, NEUTRAL_BELOW } from '../../src/shared/lib/palette'
import { THEMES, THEME_ORDER } from '../../src/entities/settings/themes'
import { accentFromPalette, contrast, hexToRgb, MIN_CONTRAST, type Hsl } from '../../src/shared/lib/accent'

let n = 0
for (const id of THEME_ORDER) {
  const t = THEMES[id]
  const theme = { mode: t.mode, base: t.vars['--color-base']!, onAccent: t.vars['--color-on-accent']! }
  for (let h = 0; h < 360; h += 15)
    for (const s of [0.3, 0.6, 1])
      for (const l of [0.15, 0.4, 0.6, 0.85]) {
        const v = accentFromPalette([[h, s, l]], theme)
        assert.ok(v, `${id} h${h} s${s} l${l} gave no accent`)
        const acc = hexToRgb(v['--color-accent'])
        const c = contrast(acc, hexToRgb(theme.base))
        assert.ok(c >= MIN_CONTRAST - 0.05, `${id} h${h} s${s} l${l}: contrast ${c.toFixed(2)} against background`)
        if (t.mode === 'light') assert.ok(contrast(acc, [255, 255, 255]) >= 2.95, `${id} h${h}: white text on accent too faint`)
        n++
      }
}

const dark = { mode: 'dark' as const, base: '#0e0f11', onAccent: '#0d1014' }
// No colours to go on: the theme keeps its own accent.
assert.equal(accentFromPalette([], dark), null)
// Black-and-white covers get a neutral accent: white on dark themes (dark text on it), near-black on light ones.
const bw = accentFromPalette([[0, 0, 0.5], [200, 0.05, 0.2], [0, 0, 0.98]], dark)!
assert.equal(bw['--color-accent'], '#ececec')
assert.equal(bw['--color-on-accent'], '#121212')
const bwLight = accentFromPalette([[0, 0, 0.5], [0, 0, 0.9]], { mode: 'light', base: '#f4f4f2', onAccent: '#ffffff' })!
assert.equal(bwLight['--color-accent'], '#262626')
assert.equal(bwLight['--color-on-accent'], '#ffffff')
// A mostly white cover with a small warm patch counts as neutral; a colourful one doesn't.
{
  const px = (n: number, rgb: number[]) => Array.from({ length: n }, () => [...rgb, 255]).flat()
  const whiteSleeve = [...px(900, [245, 244, 242]), ...px(60, [120, 112, 110]), ...px(40, [200, 140, 130])]
  assert.ok(colourfulShare(whiteSleeve) < NEUTRAL_BELOW, 'white sleeve with a skin-tone patch')
  const colourful = [...px(600, [40, 90, 200]), ...px(400, [240, 240, 240])]
  assert.ok(colourfulShare(colourful) > NEUTRAL_BELOW)
  assert.ok(colourfulShare(px(100, [20, 20, 24])) === 0, 'near-black reads as black')
}
// A colourful colour wins over a bigger grey one.
const grey: Hsl = [0, 0.02, 0.4]
const red: Hsl = [5, 0.8, 0.5]
const v = accentFromPalette([grey, red], dark)!
const [r, g, b] = hexToRgb(v['--color-accent'])
assert.ok(r > g && r > b, 'picked the red, not the grey')

console.log(`accent: ${n} colours checked in ${THEME_ORDER.length} themes, all readable`)
