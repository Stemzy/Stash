import { createStore, useStore } from '@/shared/lib/store'
import { api } from '@/shared/api'
import type { ThemeDef, ThemeId } from './themes'
import { customThemesStore, getTheme, isThemeId, themePreviewStore, useThemePreview } from './customThemes'
import { applyTheme } from './applyTheme'

export type BackdropStyle = 'blur' | 'glow' | 'off'

export interface PlaybackSettings {
  /** Prepare songs in the background (validation, lookups, upcoming audio). */
  smart: boolean
  /** Check every song of a playlist right after it's imported. */
  onImport: boolean
  /** Prepare the whole playlist you open. */
  onOpen: boolean
  /** How many upcoming songs to get ready (1–5). */
  lookahead: number
  /** Playback cache size limit, in MB. */
  cacheMB: number
  /** Keep playlist songs on this PC (in the playback cache), so they're ready after a restart. */
  keepSongs: boolean
  /** How hard background preparation works: 1–2, 2–4 or up to 6 workers. */
  mode: PrepMode
  /** Let the number of workers follow measured speed, rate limits, CPU and stalls. */
  adaptive: boolean
  /** Keep preparing the playlist after you leave it. */
  whileBrowsing: boolean
  /** Background preparation paused (songs you play still load). */
  paused: boolean
}

export type PrepMode = 'efficiency' | 'balanced' | 'performance'
export const PREP_MODES: PrepMode[] = ['efficiency', 'balanced', 'performance']

export const CACHE_SIZES = [512, 1024, 2048, 5120, 10240, 20480]

function cleanPlayback(v: unknown): PlaybackSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const n = (x: unknown, ok: (n: number) => boolean, d: number) => (typeof x === 'number' && ok(x) ? x : d)
  return {
    smart: o.smart !== false,
    onImport: o.onImport !== false,
    onOpen: o.onOpen !== false,
    lookahead: n(o.lookahead, (x) => Number.isInteger(x) && x >= 1 && x <= 5, 2),
    cacheMB: n(o.cacheMB, (x) => CACHE_SIZES.includes(x), 2048),
    keepSongs: o.keepSongs !== false,
    mode: PREP_MODES.includes(o.mode as PrepMode) ? (o.mode as PrepMode) : 'balanced',
    adaptive: o.adaptive !== false,
    whileBrowsing: o.whileBrowsing !== false,
    paused: o.paused === true
  }
}

export interface Settings {
  backdrop: BackdropStyle
  /** Moving, beat-reactive background while media plays in the Library. */
  liveBackdrop: boolean
  /** Time-synced lyrics in Now Playing (from LRCLIB). */
  lyrics: boolean
  /** "Listening to Stash" on Discord while music plays (needs your Discord application's ID). */
  discord: { enabled: boolean; clientId: string }
  /** The faint illustration behind the whole app. */
  backgroundArt: boolean
  folders: { videos: string; music: string }
  concurrency: number
  /** Appearance theme. Existing installs (no value saved) get Default: their look doesn't change. */
  theme: ThemeId
  /** Ambient intensity 0–100, remembered per theme; a theme with no saved value uses its own default. */
  ambientIntensity: Partial<Record<ThemeId, number>>
  /** The pop-and-punch intro when Stash opens (on unless turned off). */
  startupAnimation: boolean
  /** While a song plays, the accent colour comes from its cover art (on unless turned off). */
  artworkAccent: boolean
  /** Imported-playlist playback: getting songs ready ahead of time. */
  playback: PlaybackSettings
  /** 2000s-style interface sounds; both off by default. Volume 0–100. */
  sounds: { downloads: boolean; clicks: boolean; volume: number; /** The pop-and-punch sounds when Stash opens (on unless turned off). */ startup: boolean }
}

// Storage key from before the app was renamed to Stash; kept so saved settings carry over.
const KEY = 'downloader.settings.v1'

function load(): Partial<Settings> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>
  } catch {
    return {}
  }
}

const saved = load()

export const settingsStore = createStore<Settings>({
  backdrop: saved.backdrop ?? 'blur',
  liveBackdrop: saved.liveBackdrop ?? true,
  lyrics: saved.lyrics !== false,
  discord: {
    enabled: saved.discord?.enabled !== false,
    clientId: typeof saved.discord?.clientId === 'string' && /^\d{17,20}$/.test(saved.discord.clientId) ? saved.discord.clientId : ''
  },
  backgroundArt: saved.backgroundArt ?? true,
  folders: { videos: saved.folders?.videos ?? '', music: saved.folders?.music ?? '' },
  concurrency: saved.concurrency ?? 2,
  theme: isThemeId(saved.theme) ? saved.theme : 'default',
  ambientIntensity: cleanIntensity(saved.ambientIntensity),
  startupAnimation: saved.startupAnimation !== false,
  artworkAccent: saved.artworkAccent !== false,
  playback: cleanPlayback(saved.playback),
  sounds: {
    downloads: saved.sounds?.downloads === true,
    clicks: saved.sounds?.clicks === true,
    startup: saved.sounds?.startup !== false,
    volume: typeof saved.sounds?.volume === 'number' && saved.sounds.volume >= 0 && saved.sounds.volume <= 100 ? Math.round(saved.sounds.volume) : 60
  }
})


function cleanIntensity(v: unknown): Partial<Record<ThemeId, number>> {
  const out: Partial<Record<ThemeId, number>> = {}
  if (v && typeof v === 'object') {
    for (const [k, n] of Object.entries(v)) if (isThemeId(k) && typeof n === 'number' && n >= 0 && n <= 100) out[k] = Math.round(n)
  }
  return out
}

/** The intensity in effect for a theme (saved value, or the theme's designed default). */
export function intensityFor(s: Pick<Settings, 'ambientIntensity'>, theme: ThemeId): number {
  return s.ambientIntensity[theme] ?? getTheme(theme).ambient.defaultIntensity
}

/** The theme on screen: the one being edited in the Theme maker, otherwise the chosen one. */
export function currentTheme(): ThemeDef {
  return themePreviewStore.get() ?? getTheme(settingsStore.get().theme)
}
export function useCurrentTheme(): ThemeDef {
  const preview = useThemePreview()
  const { theme } = useSettings()
  useStore(customThemesStore)
  return preview ?? getTheme(theme)
}

// Apply the saved theme before the first paint, then follow changes.
applyTheme(currentTheme())
const follow = () => applyTheme(currentTheme())
settingsStore.subscribe(follow)
themePreviewStore.subscribe(follow)
customThemesStore.subscribe(follow)

settingsStore.subscribe(() => {
  try {
    localStorage.setItem(KEY, JSON.stringify(settingsStore.get()))
  } catch {
    /* storage unavailable: settings just won't persist */
  }
})

// Fill in the default folder (Downloads) the first time. Earlier versions defaulted to
// Videos and Music, which Windows' ransomware protection can block; a saved folder that
// is still exactly that old default (never changed by the user) moves to Downloads once.
const FOLDERS_MOVED = 'downloader.folders-to-downloads.v1'
let movedAlready = false
try {
  movedAlready = localStorage.getItem(FOLDERS_MOVED) === '1'
} catch {
  /* no storage */
}
if (!saved.folders?.videos || !saved.folders?.music || !movedAlready) {
  void api.system.defaultFolders().then((d) => {
    const same = (a: string, b?: string) => !!b && a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()
    settingsStore.set((s) => {
      const pick = (cur: string, def: string, old?: string) => (!cur || (!movedAlready && same(cur, old)) ? def : cur)
      return { ...s, folders: { videos: pick(s.folders.videos, d.videos, d.previous?.videos), music: pick(s.folders.music, d.music, d.previous?.music) } }
    })
    try {
      localStorage.setItem(FOLDERS_MOVED, '1')
    } catch {
      /* no storage */
    }
  })
}

// The main process runs the queue, so it needs the limit too.
let sentConcurrency = 0
const syncConcurrency = () => {
  const n = settingsStore.get().concurrency
  if (n !== sentConcurrency) {
    sentConcurrency = n
    void api.jobs.setConcurrency(n)
  }
}
syncConcurrency()
settingsStore.subscribe(syncConcurrency)

export const useSettings = (): Settings => useStore(settingsStore)

export function updateSettings(patch: Partial<Settings>): void {
  settingsStore.set((s) => ({ ...s, ...patch }))
}
