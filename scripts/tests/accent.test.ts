// Artwork accent: every cover colour, in every theme, gives a readable accent.
import assert from 'node:assert/strict'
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
// Grey and black-and-white covers keep the theme's own accent.
assert.equal(accentFromPalette([], dark), null)
assert.equal(accentFromPalette([[0, 0, 0.5], [200, 0.05, 0.2], [0, 0, 0.98]], dark), null)
// A colourful colour wins over a bigger grey one.
const grey: Hsl = [0, 0.02, 0.4]
const red: Hsl = [5, 0.8, 0.5]
const v = accentFromPalette([grey, red], dark)!
const [r, g, b] = hexToRgb(v['--color-accent'])
assert.ok(r > g && r > b, 'picked the red, not the grey')

console.log(`accent: ${n} colours checked in ${THEME_ORDER.length} themes, all readable`)
