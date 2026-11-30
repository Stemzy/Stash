import type { StashApi } from '@shared/ipc-contract'

declare global {
  interface Window {
    api?: StashApi
  }
}

// Typed access to the preload bridge. When the renderer is opened in a plain
// browser (no Electron), a harmless fallback keeps the UI usable for review.
const fallback: StashApi = {
  platform: 'browser',
  system: {
    pickFolder: async () => null,
    defaultFolders: async () => ({ videos: 'C:\\Users\\you\\Downloads', music: 'C:\\Users\\you\\Downloads' }),
    toolsStatus: async () => [],
    setAppearance: async () => undefined
  },
  appUpdate: {
    status: async () => ({ phase: 'unsupported', current: __APP_VERSION__ }),
    check: async () => ({ phase: 'unsupported', current: __APP_VERSION__ }),
    download: async () => undefined,
    install: async () => undefined,
    later: async () => undefined,
    skip: async () => undefined,
    onChange: () => () => undefined
  },
  updates: {
    state: async () => ({ auto: false, progress: { phase: 'idle' } }),
    setAuto: async () => ({ auto: false, progress: { phase: 'idle' } }),
    checkNow: async () => ({ auto: false, progress: { phase: 'idle' } }),
    onProgress: () => () => undefined
  },
  media: {
    analyze: async () => ({ ok: false, error: { code: 'TOOLS_MISSING' } }),
    cancelAnalyze: async () => undefined
  },
  jobs: {
    enqueueAudio: async () => ({ ok: false, message: 'Only available in the desktop app.' }),
    enqueueVideo: async () => ({ ok: false, message: 'Only available in the desktop app.' }),
    list: async () => [],
    cancel: async () => undefined,
    pause: async () => undefined,
    resume: async () => undefined,
    retry: async () => false,
    again: async () => ({ ok: false, message: 'Only available in the desktop app.' }),
    remove: async () => undefined,
    clearHistory: async () => undefined,
    reveal: async () => 'missing',
    deleteDownload: async () => 'failed',
    reorder: async () => undefined,
    setConcurrency: async () => undefined,
    onUpdate: () => () => undefined
  },
  library: {
    list: async () => [],
    openExternal: async () => false
  },
  stream: {
    readPlaylist: async () => ({ ok: false, message: 'Importing only works in the Stash app.' }),
    match: async () => ({ ok: false }),
    prepare: async () => undefined,
    setActive: async () => undefined,
    readiness: async () => [],
    onStatus: () => () => undefined,
    configure: async () => undefined,
    cacheUsage: async () => ({ bytes: 0, songs: 0, limitBytes: 2 * 1024 ** 3, persistentSongs: 0 }),
    clearCache: async () => undefined,
    stats: async () => ({ requests: 0, cacheHits: 0, bufferHits: 0, direct: 0, filled: 0, lookups: 0, lookupMedianMs: null, buffersStarted: 0, duplicatesAvoided: 0, failures: 0, firstByteMedianMs: null, firstByteP95Ms: null, processes: 0 }),
    why: async () => null,
    diagnostics: async () => ({ mode: 'balanced', adaptive: true, workersAllowed: 0, workersActive: 0, pausedForMs: 0, queued: 0, running: 0, completed: 0, avgPrepMs: null, perMinute: null, songsPerWorker: 1, processes: 0, groups: 0, startupMs: null, duplicatesAvoided: 0, reused: { matchesReused: 0, validationsReused: 0, sourcesRestored: 0, sourcesReused: 0, expired: 0, writes: 0, recordings: 0, matches: 0, sources: 0 }, cacheHitRate: null, rebuffers: 0, recentErrors: [], adjustments: [] }),
    rebuffer: async () => undefined,
    recheck: async () => undefined
  },
  lyrics: {
    get: async () => ({ ok: true, lyrics: null })
  },
  covers: {
    save: async () => null,
    remove: async () => undefined
  },
  discord: {
    configure: async () => undefined,
    setPresence: async () => undefined,
    status: async () => ({ state: 'off' }),
    onStatus: () => () => undefined
  },
  spotify: {
    status: async () => ({ clientId: null, connected: false, user: null, signingIn: false, redirectUri: 'http://127.0.0.1:43821/callback' }),
    connect: async () => ({ ok: false, message: 'Only works in the Stash app.' }),
    cancel: async () => undefined,
    disconnect: async () => ({ clientId: null, connected: false, user: null, signingIn: false, redirectUri: 'http://127.0.0.1:43821/callback' }),
    playlists: async () => ({ ok: false, message: 'Only works in the Stash app.' })
  },

  lab: {
    pickFile: async () => ({ ok: false, code: 'TOOLS_MISSING', message: 'Desktop app only.' }),
    openDropped: async () => ({ ok: false, code: 'TOOLS_MISSING', message: 'Desktop app only.' }),
    openLibrary: async () => ({ ok: false, code: 'TOOLS_MISSING', message: 'Desktop app only.' }),
    waveform: async () => ({ ok: false, code: 'TOOLS_MISSING' }),
    analyzeKey: async () => ({ ok: false, code: 'TOOLS_MISSING' }),
    analyzeTempo: async () => ({ ok: false, code: 'TOOLS_MISSING' }),
    pcm: async () => ({ ok: false, code: 'TOOLS_MISSING' }),
    cancel: async () => undefined,
    saveUser: async () => false,
    close: async () => undefined,
    onProgress: () => () => undefined,
    peaks: async () => ({ ok: false, code: 'TOOLS_MISSING' }),
    measure: async () => ({ ok: false, code: 'TOOLS_MISSING' }),
    preview: async () => ({ ok: false, code: 'TOOLS_MISSING' }),
    exportAudio: async () => ({ ok: false, code: 'TOOLS_MISSING' }),
    revealExport: async () => false
  }
}

export const api: StashApi = window.api ?? fallback
export const isElectron = !!window.api
