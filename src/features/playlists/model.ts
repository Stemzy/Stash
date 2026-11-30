// Playlists and Liked Songs.
//
// A playlist stores only song details and a reference to where the audio is,
// never the audio itself. Today every reference points at a song in your
// Library ("local:<id>"); streamed songs (YouTube, SoundCloud…) will use the
// same shape with their own prefix, so nothing here changes when they arrive.
//
// Each entry keeps a copy of the title, artist, length and cover, so a playlist
// still shows a song whose file was deleted (greyed out, not playable).

import type { LibraryItem } from '@shared/types/library'
import { parseRef, type ImportService, type StreamProblem } from '@shared/stream'
import { createStore, useStore } from '@/shared/lib/store'

export interface PlaylistTrack {
  /** Where the audio is: `local:<library id>` for now. */
  ref: string
  title: string
  artist?: string
  durationSec?: number
  artworkUrl?: string
  addedAt: string
  /** A Spotify song we looked for on YouTube and couldn't find. */
  unmatched?: boolean
  /** The Spotify song this was found from (sp:…), kept for syncing later. */
  origin?: string
  /** Other good YouTube uploads of the same song, tried if this one won't play. */
  alts?: string[]
  /** Last validation: does this upload play? (kept across restarts) */
  check?: { ok: boolean; why?: StreamProblem; at: string }
  /** You picked this upload yourself: never switched automatically. */
  manual?: true
}

export interface Playlist {
  id: string
  name: string
  description: string
  /** Where it was imported from (for Sync later). */
  source?: { service: ImportService; url: string }
  /** Your own cover image (an app-thumb:// link to a file Stash keeps); otherwise a mosaic of the songs. */
  cover?: string
  tracks: PlaylistTrack[]
  createdAt: string
  updatedAt: string
}

interface State {
  playlists: Playlist[]
  liked: PlaylistTrack[]
}

export const NAME_MAX = 20
/** Deletes a cover picture that's no longer used (loaded on demand, so this file also runs in tests). */
const removeCoverFile = (url: string) => void import('@/shared/api').then(({ api }) => api.covers.remove(url)).catch(() => undefined)

/** A custom cover: a picture Stash saved (app-thumb://t/<id>). */
export const COVER_URL = /^app-thumb:\/\/t\/[0-9a-f-]{36}$/
export const DESCRIPTION_MAX = 300
const TRACKS_MAX = 10_000
const KEY = 'stash.playlists.v1'

export const localRef = (libraryId: string) => `local:${libraryId}`
export const libraryIdOf = (ref: string) => (ref.startsWith('local:') ? ref.slice(6) : null)

export function trackFromItem(item: LibraryItem): PlaylistTrack {
  return {
    // Streamed songs already use their reference ("yt:…") as their id.
    ref: item.id.includes(':') ? item.id : localRef(item.id),
    title: item.title,
    artist: item.creator,
    durationSec: item.durationSec,
    artworkUrl: item.thumbnailUrl,
    addedAt: new Date().toISOString()
  }
}

// ---- loading (everything checked: this file can be edited by hand) ----------

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : '')
const optStr = (v: unknown, max: number) => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
const date = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : new Date(0).toISOString())

const PROBLEMS: StreamProblem[] = ['age', 'region', 'removed', 'private', 'bot', 'premium', 'network', 'blocked', 'unknown']
function cleanCheck(v: unknown): PlaylistTrack['check'] {
  if (!v || typeof v !== 'object') return undefined
  const c = v as Record<string, unknown>
  if (typeof c.ok !== 'boolean') return undefined
  return { ok: c.ok, why: PROBLEMS.includes(c.why as StreamProblem) ? (c.why as StreamProblem) : undefined, at: date(c.at) }
}

function cleanTrack(v: unknown): PlaylistTrack | null {
  if (!v || typeof v !== 'object') return null
  const t = v as Record<string, unknown>
  if (typeof t.ref !== 'string') return null
  // Downloaded songs: local:<id>. Streamed or Spotify songs: must be an exact, checked reference.
  if (!/^local:[A-Za-z0-9-]{1,64}$/.test(t.ref) && !parseRef(t.ref)) return null
  const art = optStr(t.artworkUrl, 2000)
  return {
    ref: t.ref,
    title: str(t.title, 300) || 'Untitled',
    artist: optStr(t.artist, 200),
    durationSec: typeof t.durationSec === 'number' && t.durationSec >= 0 && t.durationSec < 86_400 ? t.durationSec : undefined,
    // Only web and app images; never script or file URLs.
    artworkUrl: art && /^(https:|app-thumb:|app-media:|data:image\/)/.test(art) ? art : undefined,
    addedAt: date(t.addedAt),
    unmatched: t.unmatched === true && t.ref.startsWith('sp:') ? true : undefined,
    origin: typeof t.origin === 'string' && parseRef(t.origin)?.kind === 'sp' ? t.origin : undefined,
    alts: Array.isArray(t.alts) ? t.alts.filter((a): a is string => typeof a === 'string' && parseRef(a)?.kind === 'yt').slice(0, 3) : undefined,
    check: cleanCheck(t.check),
    manual: t.manual === true ? true : undefined
  }
}

function cleanTracks(v: unknown): PlaylistTrack[] {
  if (!Array.isArray(v)) return []
  const seen = new Set<string>()
  const out: PlaylistTrack[] = []
  for (const x of v.slice(0, TRACKS_MAX)) {
    const t = cleanTrack(x)
    if (t && !seen.has(t.ref)) {
      seen.add(t.ref)
      out.push(t)
    }
  }
  return out
}

const SERVICES: ImportService[] = ['youtube', 'ytmusic', 'soundcloud', 'spotify', 'apple']
function cleanSource(v: unknown): Playlist['source'] {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  if (!SERVICES.includes(o.service as ImportService) || typeof o.url !== 'string' || !/^https:\/\/[^\s]{1,600}$/.test(o.url)) return undefined
  return { service: o.service as ImportService, url: o.url }
}

export function parseState(raw: string | null): State {
  try {
    const v = JSON.parse(raw ?? '{}') as Record<string, unknown>
    const playlists = Array.isArray(v.playlists)
      ? v.playlists.flatMap((p): Playlist[] => {
          if (!p || typeof p !== 'object') return []
          const o = p as Record<string, unknown>
          if (typeof o.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(o.id)) return []
          return [
            {
              id: o.id,
              name: str(o.name, NAME_MAX).trim() || 'Playlist',
              description: str(o.description, DESCRIPTION_MAX),
              tracks: cleanTracks(o.tracks),
              source: cleanSource(o.source),
              cover: typeof o.cover === 'string' && COVER_URL.test(o.cover) ? o.cover : undefined,
              createdAt: date(o.createdAt),
              updatedAt: date(o.updatedAt)
            }
          ]
        })
      : []
    return { playlists, liked: cleanTracks(v.liked) }
  } catch {
    return { playlists: [], liked: [] }
  }
}

function load(): State {
  try {
    return parseState(localStorage.getItem(KEY))
  } catch {
    return { playlists: [], liked: [] }
  }
}

export const playlistsStore = createStore<State>(load())

// Saving is grouped: many quick changes (an import matching hundreds of songs)
// write once, not hundreds of times. Anything pending is written before the app closes.
let saveTimer: ReturnType<typeof setTimeout> | undefined
function save(): void {
  saveTimer = undefined
  try {
    localStorage.setItem(KEY, JSON.stringify(playlistsStore.get()))
  } catch {
    /* storage full: changes still work until the app closes */
  }
}
playlistsStore.subscribe(() => {
  if (!saveTimer) saveTimer = setTimeout(save, 400)
})
if (typeof window !== 'undefined')
  window.addEventListener('beforeunload', () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      save()
    }
  })
export const usePlaylists = () => useStore(playlistsStore)

const now = () => new Date().toISOString()
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

function update(id: string, fn: (p: Playlist) => Playlist): void {
  playlistsStore.set((s) => ({ ...s, playlists: s.playlists.map((p) => (p.id === id ? { ...fn(p), updatedAt: now() } : p)) }))
}

export const playlists = {
  create(name: string, description = ''): Playlist {
    const p: Playlist = {
      id: newId(),
      name: name.trim().slice(0, NAME_MAX) || 'Playlist',
      description: description.trim().slice(0, DESCRIPTION_MAX),
      tracks: [],
      createdAt: now(),
      updatedAt: now()
    }
    playlistsStore.set((s) => ({ ...s, playlists: [...s.playlists, p] }))
    return p
  },

  /** `cover`: a saved picture's link, or null to go back to the song mosaic. The old picture file is deleted. */
  edit(id: string, patch: { name?: string; description?: string; cover?: string | null }): void {
    const before = playlistsStore.get().playlists.find((x) => x.id === id)?.cover
    update(id, (p) => ({
      ...p,
      name: patch.name !== undefined ? patch.name.trim().slice(0, NAME_MAX) || p.name : p.name,
      description: patch.description !== undefined ? patch.description.trim().slice(0, DESCRIPTION_MAX) : p.description,
      cover: patch.cover === undefined ? p.cover : patch.cover && COVER_URL.test(patch.cover) ? patch.cover : undefined
    }))
    if (patch.cover !== undefined && before && before !== patch.cover) removeCoverFile(before)
  },

  /** A playlist imported from another app, with its songs. */
  createImported(name: string, description: string, tracks: PlaylistTrack[], source: Playlist['source']): Playlist {
    const p = playlists.create(name, description)
    const seen = new Set<string>()
    const clean = tracks.filter((t) => !seen.has(t.ref) && (seen.add(t.ref), true)).slice(0, TRACKS_MAX)
    update(p.id, (x) => ({ ...x, tracks: clean, source }))
    return { ...p, tracks: clean, source }
  },

  /** Swaps one song for another (e.g. a Spotify song once it's found on YouTube). Keeps its place. */
  replaceTrack(id: string, ref: string, next: Partial<PlaylistTrack> & { ref: string }): void {
    update(id, (p) => {
      if (p.tracks.some((t) => t.ref === next.ref && t.ref !== ref)) return { ...p, tracks: p.tracks.filter((t) => t.ref !== ref) }
      return { ...p, tracks: p.tracks.map((t) => (t.ref === ref ? { ...t, ...next } : t)) }
    })
  },

  remove(id: string): void {
    const cover = playlistsStore.get().playlists.find((x) => x.id === id)?.cover
    playlistsStore.set((s) => ({ ...s, playlists: s.playlists.filter((p) => p.id !== id) }))
    if (cover) removeCoverFile(cover)
  },

  /** Adds songs to the end, skipping ones already in it. Returns how many were added. */
  add(id: string, tracks: PlaylistTrack[]): number {
    const p = playlistsStore.get().playlists.find((x) => x.id === id)
    if (!p) return 0
    const have = new Set(p.tracks.map((t) => t.ref))
    const fresh = tracks.filter((t) => !have.has(t.ref) && (have.add(t.ref), true))
    if (fresh.length) update(id, (x) => ({ ...x, tracks: [...x.tracks, ...fresh].slice(0, TRACKS_MAX) }))
    return fresh.length
  },

  /** Applies changes to every playlist entry (in any playlist) that points at a song. One save for the batch. */
  patchByRef(patches: Map<string, (t: PlaylistTrack) => PlaylistTrack>): void {
    if (!patches.size) return
    let changed = false
    const apply = (list: PlaylistTrack[]) =>
      list.map((t) => {
        const fn = patches.get(t.ref)
        if (!fn) return t
        const next = fn(t)
        if (next !== t) changed = true
        return next
      })
    const s = playlistsStore.get()
    const next = { playlists: s.playlists.map((p) => ({ ...p, tracks: apply(p.tracks) })), liked: apply(s.liked) }
    if (changed) playlistsStore.set(next)
  },

  removeTrack(id: string, ref: string): void {
    update(id, (p) => ({ ...p, tracks: p.tracks.filter((t) => t.ref !== ref) }))
  },

  isLiked(ref: string): boolean {
    return playlistsStore.get().liked.some((t) => t.ref === ref)
  },

  /** Likes or unlikes a song. Newest likes go first, like most music apps. */
  toggleLike(track: PlaylistTrack): boolean {
    const liked = playlists.isLiked(track.ref)
    playlistsStore.set((s) => ({
      ...s,
      liked: liked ? s.liked.filter((t) => t.ref !== track.ref) : [{ ...track, addedAt: now() }, ...s.liked].slice(0, TRACKS_MAX)
    }))
    return !liked
  }
}

/** Up to four different covers for a playlist's 2×2 mosaic. */
export function mosaicOf(tracks: PlaylistTrack[]): string[] {
  const out: string[] = []
  for (const t of tracks) {
    if (t.artworkUrl && !out.includes(t.artworkUrl)) out.push(t.artworkUrl)
    if (out.length === 4) break
  }
  return out
}
