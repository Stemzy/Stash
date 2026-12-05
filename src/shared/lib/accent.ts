// Artwork accent: turns a cover's colours into an accent colour that fits a theme.
// Pure functions (no DOM), so the contrast rules can be tested on their own.

export type Hsl = [number, number, number] // h 0–360, s/l 0–1

export interface AccentTheme {
  mode: 'dark' | 'light'
  /** The theme's window background (#rrggbb). The accent must stand out against it. */
  base: string
  /** The theme's own text-on-accent colour, used on dark themes. */
  onAccent: string
}

/** The accent-related CSS variables a theme defines, in the same names. */
export const ACCENT_VARS = [
  '--color-accent',
  '--color-accent-hover',
  '--color-accent-press',
  '--color-on-accent',
  '--color-selected',
  '--focus-halo',
  '--selection'
] as const

export type AccentVars = Record<(typeof ACCENT_VARS)[number], string>

/** Minimum contrast of the accent against the window background (the WCAG level for icons and large text). */
export const MIN_CONTRAST = 3.2

/**
 * Picks the cover's most colourful dominant colour and tones it for the theme:
 * muted like the built-in accents, light on dark themes, deeper on light ones,
 * always readable against the background. A neutral cover (white, grey, black;
 * all its colours unsaturated) gets a neutral accent: white on dark themes,
 * near-black on light ones. Returns null when there's nothing to go on.
 */
export function accentFromPalette(colors: Hsl[], theme: AccentTheme): AccentVars | null {
  if (colors.length && colors.every(([, s]) => s < 0.06)) return neutralAccent(theme)
  // Dominant colours come most-dominant first; a clearly colourful one wins over a bigger dull one.
  const pick = colors.find(([, s, l]) => s >= 0.28 && l > 0.08 && l < 0.94) ?? colors.find(([, s, l]) => s >= 0.16 && l > 0.08 && l < 0.94)
  if (!pick) return null
  const [h, s0] = pick
  const dark = theme.mode === 'dark'
  // Calm, like the built-in accents: never neon, never grey.
  const s = clamp(s0 * 0.85, 0.32, dark ? 0.58 : 0.55)
  const base = hexToRgb(theme.base)

  // Start at a pleasant lightness, then move away from the background until it reads clearly.
  let l = dark ? 0.68 : 0.46
  for (let i = 0; i < 40 && contrast(hslToRgb(h, s, l), base) < MIN_CONTRAST; i++) l += dark ? 0.01 : -0.01
  l = clamp(l, 0.2, 0.86)

  // On light themes the accent carries white text and icons, so keep it deep enough for that too.
  if (!dark) for (let i = 0; i < 30 && contrast(hslToRgb(h, s, l), [255, 255, 255]) < 3 && l > 0.2; i++) l -= 0.01

  const rgb = hslToRgb(h, s, l)
  const [r, g, b] = rgb
  return {
    '--color-accent': toHex(rgb),
    '--color-accent-hover': toHex(hslToRgb(h, s, clamp(l + (dark ? 0.05 : -0.05), 0, 1))),
    '--color-accent-press': toHex(hslToRgb(h, s, clamp(l - (dark ? 0.03 : 0.09), 0, 1))),
    '--color-on-accent': dark ? theme.onAccent : '#ffffff',
    '--color-selected': `rgb(${r} ${g} ${b} / ${dark ? 0.11 : 0.13})`,
    '--focus-halo': `rgb(${r} ${g} ${b} / ${dark ? 0.13 : 0.2})`,
    '--selection': `rgb(${r} ${g} ${b} / ${dark ? 0.35 : 0.25})`
  }
}

/** White (dark themes) or near-black (light themes) accent, for black-and-white covers. */
export function neutralAccent(theme: AccentTheme): AccentVars {
  const dark = theme.mode === 'dark'
  const [r, g, b] = dark ? [236, 236, 236] : [38, 38, 38]
  return {
    '--color-accent': dark ? '#ececec' : '#262626',
    '--color-accent-hover': dark ? '#ffffff' : '#3a3a3a',
    '--color-accent-press': dark ? '#d2d2d2' : '#111111',
    // Text and icons on the accent (the play button): dark on white, white on near-black.
    '--color-on-accent': dark ? '#121212' : '#ffffff',
    '--color-selected': `rgb(${r} ${g} ${b} / ${dark ? 0.1 : 0.12})`,
    '--focus-halo': `rgb(${r} ${g} ${b} / ${dark ? 0.14 : 0.2})`,
    '--selection': `rgb(${r} ${g} ${b} / ${dark ? 0.3 : 0.22})`
  }
}

// ---- colour maths ----------------------------------------------------------

export function contrast(a: number[], b: number[]): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function luminance([r, g, b]: number[]): number {
  const f = (c: number) => {
    const v = c / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!)
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)]
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return [0, 0, 0]
  const n = parseInt(m[1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function toHex([r, g, b]: number[]): string {
  return '#' + [r!, g!, b!].map((v) => v.toString(16).padStart(2, '0')).join('')
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}
