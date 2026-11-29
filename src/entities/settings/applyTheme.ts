import { api } from '@/shared/api'
import { ACCENT_VARS, type AccentVars } from '@/shared/lib/accent'
import type { ThemeDef } from './themes'

let current: ThemeDef | null = null
/** Accent taken from the playing song's artwork, laid over the theme's own (null = theme accent). */
let accent: AccentVars | null = null
let fadeTimer: ReturnType<typeof setTimeout> | undefined

function write(t: ThemeDef): void {
  const root = document.documentElement
  for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v)
  if (accent) for (const k of ACCENT_VARS) root.style.setProperty(k, accent[k])
  root.dataset.theme = t.id
  root.style.colorScheme = t.mode
}

/**
 * Applies a theme to the whole window. The first call (at startup) is instant so
 * nothing flashes; later switches crossfade the window (~300ms) unless the user
 * prefers reduced motion. Also tells the main process, so the caption buttons and
 * native menus follow.
 */
export function applyTheme(t: ThemeDef): void {
  if (t === current) return
  const prev = current
  current = t
  // Crossfade only when switching to another theme; colour tweaks in the Theme maker apply at once.
  const fade = prev !== null && prev.id !== t.id
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown }
  if (fade && !reduce && doc.startViewTransition) doc.startViewTransition(() => write(t))
  else write(t)
  // Only tell the window when its frame colours actually change (the Theme maker updates many times a second).
  const look = { mode: t.mode, symbolColor: t.vars['--color-fg-2']!, background: t.vars['--color-base']! }
  const key = `${look.mode}|${look.symbolColor}|${look.background}`
  if (key !== sent) {
    sent = key
    clearTimeout(sendTimer)
    sendTimer = setTimeout(() => void api.system.setAppearance(look), prev === null ? 0 : 120)
  }
}
let sent = ''
let sendTimer: ReturnType<typeof setTimeout> | undefined

/** Same values as the current accent override? (Avoids restarting the fade for nothing.) */
function same(a: AccentVars | null, b: AccentVars | null): boolean {
  if (!a || !b) return a === b
  return ACCENT_VARS.every((k) => a[k] === b[k])
}

/**
 * Sets (or clears, with null) the artwork accent. The colour glides over ~0.8s;
 * the fade is switched on only for this change, so theme switches stay as they were.
 */
export function setAccentOverride(next: AccentVars | null): void {
  if (same(accent, next)) return
  accent = next
  if (current === null) return
  const root = document.documentElement
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (!reduce) {
    root.dataset.accentFade = ''
    clearTimeout(fadeTimer)
    fadeTimer = setTimeout(() => delete root.dataset.accentFade, 1000)
  }
  const vars = next ?? current.vars
  for (const k of ACCENT_VARS) root.style.setProperty(k, vars[k]!)
}
