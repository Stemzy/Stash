// Themes made in the Theme maker: saved on this PC, plus the draft being edited.
import { createStore, useStore } from '@/shared/lib/store'
import { THEMES, isBuiltinThemeId, type ThemeDef, type ThemeId } from './themes'
import { buildTheme, isValidSpec, themeIdFor, type CustomThemeSpec } from './themeBuild'

const KEY = 'stash.custom-themes.v1'
const MAX_THEMES = 40

function load(): CustomThemeSpec[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter(isValidSpec).slice(0, MAX_THEMES) : []
  } catch {
    return []
  }
}

export const customThemesStore = createStore<CustomThemeSpec[]>(load())
customThemesStore.subscribe(() => {
  try {
    localStorage.setItem(KEY, JSON.stringify(customThemesStore.get()))
  } catch {
    /* storage full or unavailable: themes still work until the app closes */
  }
})
export const useCustomThemes = () => useStore(customThemesStore)

/** The theme being edited right now: shown across the whole app until saved or cancelled. */
export const themePreviewStore = createStore<ThemeDef | null>(null)
export const useThemePreview = () => useStore(themePreviewStore)

const built = new Map<string, { spec: CustomThemeSpec; def: ThemeDef }>()

/** Any theme by id. A custom theme that was deleted falls back to Default. */
export function getTheme(id: ThemeId): ThemeDef {
  if (isBuiltinThemeId(id)) return THEMES[id]
  const spec = customThemesStore.get().find((s) => themeIdFor(s) === id)
  if (!spec) return THEMES.default
  const hit = built.get(id)
  if (hit?.spec === spec) return hit.def
  const def = buildTheme(spec)
  built.set(id, { spec, def })
  return def
}

/** A saved id that still points at a theme. */
export function isThemeId(v: unknown): v is ThemeId {
  if (isBuiltinThemeId(v)) return true
  return typeof v === 'string' && customThemesStore.get().some((s) => themeIdFor(s) === v)
}

export const newThemeKey = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

export const customThemeActions = {
  save(spec: CustomThemeSpec) {
    customThemesStore.set((list) => {
      const i = list.findIndex((s) => s.id === spec.id)
      if (i >= 0) return list.map((s, j) => (j === i ? spec : s))
      return [...list, spec].slice(-MAX_THEMES)
    })
  },
  remove(id: string) {
    customThemesStore.set((list) => list.filter((s) => s.id !== id))
  },
  preview(spec: CustomThemeSpec | null) {
    themePreviewStore.set(spec ? buildTheme(spec) : null)
  }
}
