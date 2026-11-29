// Theme maker: a handful of picked colours → a complete theme.
//
// People pick six colours; every other value a theme needs (muted text, lines,
// hovers, glass, shadows, the background treatment) is worked out here, using
// the same ratios the built-in themes were designed with. Pure functions only,
// so it can be tested without the app.

import { contrast, hexToRgb, hslToRgb } from '@/shared/lib/accent'
import { THEMES, pool, type BuiltinThemeId, type ThemeDef, type ThemeId } from './themes'

export interface CustomThemeSpec {
  /** Stable id (without the `custom:` prefix). */
  id: string
  name: string
  /** Window background. Also decides dark or light. */
  base: string
  sidebar: string
  /** Content panels and cards. */
  panel: string
  text: string
  accent: string
  /** Optional coloured light mixed into the background (like Pink's blush). */
  glow: string | null
}

export type KeyColor = 'base' | 'sidebar' | 'panel' | 'text' | 'accent'

export const MAX_NAME = 28
const HEX = /^#[0-9a-f]{6}$/i

export const themeIdFor = (spec: Pick<CustomThemeSpec, 'id'>): ThemeId => `custom:${spec.id}`

/** Dark or light, from how bright the background is. */
export function modeOf(base: string): 'dark' | 'light' {
  const [r, g, b] = hexToRgb(base)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 140 ? 'dark' : 'light'
}

/** The six key colours of a built-in theme, to start a new one from. */
export function specFrom(id: BuiltinThemeId): Omit<CustomThemeSpec, 'id' | 'name'> {
  const v = THEMES[id].vars
  const glows: Partial<Record<BuiltinThemeId, string>> = { pink: '#f0aac8', ocean: '#96d7e6' }
  return {
    base: v['--color-base']!,
    sidebar: v['--color-sidebar']!,
    panel: v['--color-raised']!,
    text: v['--color-fg']!,
    accent: v['--color-accent']!,
    glow: glows[id] ?? null
  }
}

/** Every value a theme needs, derived from the six picked colours. */
export function buildTheme(spec: CustomThemeSpec): ThemeDef {
  const dark = modeOf(spec.base) === 'dark'
  const base = hexToRgb(spec.base)
  const side = hexToRgb(spec.sidebar)
  const panel = hexToRgb(spec.panel)
  const text = hexToRgb(spec.text)
  const acc = hexToRgb(spec.accent)
  const white: Rgb = [255, 255, 255]
  const black: Rgb = [0, 0, 0]

  // Muted text: part-way to the background, pulled back toward the text colour if it gets too faint.
  const fg2 = readableMix(text, base, dark ? 0.37 : 0.3, 4.5)
  const fg3 = readableMix(text, base, dark ? 0.62 : 0.48, 2.4)
  const onAccent = contrast(acc, white) >= contrast(acc, [13, 16, 20]) ? '#ffffff' : hex(mix(base, black, 0.2))
  // Shadows: black on dark themes; tinted with the text colour on light ones, so they never look grey and dirty.
  const sh = dark ? '0 0 0' : css(text)

  const vars: Record<string, string> = {
    '--color-base': spec.base,
    '--color-sidebar': spec.sidebar,
    '--color-raised': spec.panel,
    '--color-surface': rgba(panel, dark ? 0.92 : 0.9),
    '--color-elevated': hex(mix(panel, dark ? text : white, dark ? 0.05 : 0.5)),
    '--color-hover': dark ? rgba(text, 0.05) : hex(mix(base, text, 0.06)),
    '--color-selected': rgba(acc, dark ? 0.11 : 0.13),
    '--color-overlay': rgba(mix(panel, base, 0.3), dark ? 0.72 : 0.8),
    '--color-line': dark ? rgba(text, 0.06) : hex(mix(base, text, 0.07)),
    '--color-line-strong': dark ? rgba(text, 0.12) : hex(mix(base, text, 0.11)),
    '--color-fg': spec.text,
    '--color-fg-2': hex(fg2),
    '--color-fg-3': hex(fg3),
    '--color-accent': spec.accent,
    '--color-accent-hover': hex(shift(acc, dark ? 0.06 : -0.05)),
    '--color-accent-press': hex(shift(acc, dark ? -0.03 : -0.1)),
    '--color-on-accent': onAccent,
    // Status colours stay the proven built-in ones, so they never clash with the accent's meaning.
    '--color-success': dark ? '#7fb89a' : '#3e8a62',
    '--color-warning': dark ? '#d4b072' : '#a8792a',
    '--color-danger': dark ? '#d9817a' : '#c25a50',
    '--color-ink': spec.text,
    '--color-shade': dark ? '#000000' : hex(mix(base, text, 0.13)),
    '--focus-halo': rgba(acc, dark ? 0.13 : 0.2),
    '--card-bg': dark ? rgba(text, 0.03) : 'rgb(255 255 255 / 0.6)',
    '--shadow-card': dark ? `inset 0 1px 0 rgb(255 255 255 / 0.035), 0 1px 2px rgb(0 0 0 / 0.25)` : `0 1px 2px rgb(${sh} / 0.06)`,
    '--glass-panel-bg': rgba(dark ? mix(panel, base, 0.25) : mix(base, panel, 0.5), dark ? 0.82 : 0.84),
    '--glass-popover-bg': rgba(dark ? mix(panel, text, 0.04) : panel, 0.97),
    '--glass-toast-bg': rgba(dark ? mix(panel, text, 0.03) : panel, dark ? 0.9 : 0.92),
    '--glass-bar-bg': rgba(mix(base, side, 0.5), dark ? 0.84 : 0.86),
    '--glass-bar-hover': rgba(dark ? mix(side, text, 0.03) : side, dark ? 0.88 : 0.92),
    '--glass-sheet-bg': rgba(dark ? mix(panel, base, 0.3) : mix(base, panel, 0.5), dark ? 0.9 : 0.93),
    '--glass-border': rgba(text, dark ? 0.08 : 0.11),
    '--glass-highlight': dark ? 'rgb(255 255 255 / 0.05)' : 'rgb(255 255 255 / 0.7)',
    '--scrim-bg': dark ? rgba(mix(base, black, 0.4), 0.5) : rgba(text, 0.18),
    '--shadow-panel': dark ? '0 0 0 1px rgb(0 0 0 / 0.3), 0 24px 64px rgb(0 0 0 / 0.5)' : `0 0 0 1px rgb(${sh} / 0.04), 0 24px 56px rgb(${sh} / 0.16)`,
    '--shadow-popover': dark ? '0 12px 32px rgb(0 0 0 / 0.45)' : `0 10px 28px rgb(${sh} / 0.14)`,
    '--shadow-sheet': dark ? '0 -16px 40px rgb(0 0 0 / 0.35)' : `0 -12px 32px rgb(${sh} / 0.08)`,
    '--shadow-bar': dark ? '0 -8px 24px rgb(0 0 0 / 0.25)' : `0 -6px 20px rgb(${sh} / 0.05)`,
    '--scrollbar': rgba(text, dark ? 0.08 : 0.16),
    '--scrollbar-hover': rgba(text, dark ? 0.14 : 0.26),
    '--selection': rgba(acc, dark ? 0.35 : 0.25),
    '--sheen': dark ? 'rgb(255 255 255 / 0.05)' : 'rgb(255 255 255 / 0.6)'
  }

  const glow = spec.glow ? hexToRgb(spec.glow) : null
  return {
    id: themeIdFor(spec),
    name: spec.name || 'My theme',
    mode: dark ? 'dark' : 'light',
    preview: { base: spec.base, sidebar: spec.sidebar, panel: spec.panel, accent: spec.accent, text: spec.text, muted: hex(fg3) },
    vars,
    ambient: {
      variant: dark ? 'default' : 'light',
      defaultIntensity: 60,
      scrim: dark ? pool(css(base), 0.34, 0.66, 0.88, 0.65) : pool(css(base), 0.2, 0.54, 0.86, 0.6),
      tint: glow
        ? [
            `radial-gradient(55% 50% at 18% 0%, rgb(${css(glow)} / ${dark ? 0.2 : 0.28}) 0%, transparent 72%)`,
            `radial-gradient(45% 45% at 92% 18%, rgb(${css(glow)} / ${dark ? 0.15 : 0.22}) 0%, transparent 70%)`
          ].join(', ')
        : undefined,
      noise: dark ? 0.04 : 0.025,
      pools: dark ? 0.3 : 0.4
    }
  }
}

export interface ThemeWarning {
  color: KeyColor
  message: string
}

/** Plain-language readability problems with the picked colours (empty = all good). */
export function checkSpec(spec: CustomThemeSpec): ThemeWarning[] {
  const out: ThemeWarning[] = []
  const base = hexToRgb(spec.base)
  const panel = hexToRgb(spec.panel)
  const text = hexToRgb(spec.text)
  const acc = hexToRgb(spec.accent)
  if (contrast(text, base) < 4.5 || contrast(text, panel) < 4.5) out.push({ color: 'text', message: 'Text is hard to read on the background or panels. Try a lighter or darker text colour.' })
  if (contrast(acc, base) < 2.6) out.push({ color: 'accent', message: 'The accent blends into the background. Highlights and buttons may be hard to see.' })
  if (contrast(base, panel) < 1.04 && contrast(base, hexToRgb(spec.sidebar)) < 1.04)
    out.push({ color: 'panel', message: 'Background, sidebar and panels are almost the same colour, so the layout may look flat.' })
  return out
}

// ---- share codes -----------------------------------------------------------
// A theme travels as one line of text: "stash-theme:" + base64 of a tiny JSON.
// Only colours and a name are read back, and every value is checked.

const PREFIX = 'stash-theme:'

export function encodeShare(spec: CustomThemeSpec): string {
  const data = { v: 1, n: spec.name, b: spec.base, s: spec.sidebar, p: spec.panel, t: spec.text, a: spec.accent, g: spec.glow }
  return PREFIX + toBase64(JSON.stringify(data))
}

/** The theme in a share code, without an id (a new one is given on import), or null if the code isn't valid. */
export function decodeShare(code: string): Omit<CustomThemeSpec, 'id'> | null {
  const raw = code.trim()
  if (!raw.toLowerCase().startsWith(PREFIX) || raw.length > 600) return null
  try {
    const d = JSON.parse(fromBase64(raw.slice(PREFIX.length))) as Record<string, unknown>
    if (d.v !== 1) return null
    const colors = [d.b, d.s, d.p, d.t, d.a]
    if (!colors.every((c) => typeof c === 'string' && HEX.test(c))) return null
    if (d.g != null && !(typeof d.g === 'string' && HEX.test(d.g))) return null
    return {
      name: cleanName(d.n),
      base: (d.b as string).toLowerCase(),
      sidebar: (d.s as string).toLowerCase(),
      panel: (d.p as string).toLowerCase(),
      text: (d.t as string).toLowerCase(),
      accent: (d.a as string).toLowerCase(),
      glow: d.g ? (d.g as string).toLowerCase() : null
    }
  } catch {
    return null
  }
}

export function cleanName(v: unknown): string {
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_NAME) : ''
  return s || 'My theme'
}

/** A loaded spec is used only if every colour is a plain #rrggbb value. */
export function isValidSpec(v: unknown): v is CustomThemeSpec {
  if (!v || typeof v !== 'object') return false
  const s = v as Record<string, unknown>
  return (
    typeof s.id === 'string' &&
    /^[a-z0-9-]{1,40}$/.test(s.id) &&
    typeof s.name === 'string' &&
    [s.base, s.sidebar, s.panel, s.text, s.accent].every((c) => typeof c === 'string' && HEX.test(c)) &&
    (s.glow === null || (typeof s.glow === 'string' && HEX.test(s.glow)))
  )
}

export const isHex = (v: string) => HEX.test(v)

// ---- colour helpers --------------------------------------------------------

type Rgb = [number, number, number]

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as Rgb
}
const css = ([r, g, b]: Rgb) => `${r} ${g} ${b}`
const rgba = (c: Rgb, a: number) => `rgb(${css(c)} / ${a})`
const hex = (c: Rgb) => '#' + c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')

function readableMix(text: Rgb, base: Rgb, t: number, min: number): Rgb {
  let c = mix(text, base, t)
  while (t > 0 && contrast(c, base) < min) c = mix(text, base, (t -= 0.02))
  return c
}

/** Lighter (+) or darker (−) by an amount of HSL lightness, keeping the hue. */
function shift([r, g, b]: Rgb, dl: number): Rgb {
  return dl >= 0 ? mix([r, g, b], [255, 255, 255], dl * 1.6) : mix([r, g, b], [0, 0, 0], -dl * 1.6)
}

function toBase64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  bytes.forEach((b) => (bin += String.fromCharCode(b)))
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64(s: string): string {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
}

/**
 * "Surprise me": a random but balanced set of key colours. One base hue for the
 * room, an accent that is either close to it or across the colour wheel, and
 * sometimes a glow. Always passes the readability checks.
 */
export function randomColors(rand: () => number = Math.random): Omit<CustomThemeSpec, 'id' | 'name'> {
  const h = Math.floor(rand() * 360)
  const dark = rand() < 0.6
  const offsets = [0, 25, -25, 150, 180, 210]
  const ah = (h + offsets[Math.floor(rand() * offsets.length)]! + 360) % 360
  const gh = (ah + (rand() < 0.5 ? 0 : 40)) % 360
  const glow = rand() < 0.65
  const c = (hh: number, s: number, l: number) => hex(hslToRgb(hh, s, l) as Rgb)
  const base = dark ? c(h, 0.2, 0.07) : c(h, 0.5, 0.955)
  // Accent: start at a nice lightness, then move away from the background until it clearly stands out.
  const as = dark ? 0.5 + rand() * 0.2 : 0.45 + rand() * 0.15
  let al = dark ? 0.68 : 0.44
  while (contrast(hslToRgb(ah, as, al), hexToRgb(base)) < 3.2 && al > 0.15 && al < 0.9) al += dark ? 0.02 : -0.02
  const accent = c(ah, as, al)
  return dark
    ? { base, sidebar: c(h, 0.18, 0.1), panel: c(h, 0.17, 0.125), text: c(h, 0.18, 0.93), accent, glow: glow ? c(gh, 0.7, 0.58) : null }
    : { base, sidebar: c(h, 0.4, 0.915), panel: c(h, 0.6, 0.99), text: c(h, 0.3, 0.2), accent, glow: glow ? c(gh, 0.75, 0.8) : null }
}
