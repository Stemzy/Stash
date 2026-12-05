import type { ReadyState, StreamStatus } from '@shared/types/playback'
import { api } from '@/shared/api'
import { createStore, useStore } from '@/shared/lib/store'
import { settingsStore } from '@/entities/settings/model'
import { playlists, playlistsStore, type PlaylistTrack } from './model'

// How ready each streamed song is this session (from the preparation engine),
// plus what's worth remembering across restarts: whether an upload plays.
//
// When a validation finds that an automatically matched upload can't play
// (age-restricted, removed…), the song switches to the next saved back-up
// right away (before you ever press play) and that one gets checked too.
// Songs you linked yourself are never switched.

export const readyStore = createStore<Record<string, ReadyState>>({})
export const useReadiness = () => useStore(readyStore)

// Measured throughput (songs that became ready, with when) for the indicator's time estimate.
const readyTimes: number[] = []
/** Songs per minute over the last few minutes, or null when there isn't enough to go on. */
export function preparedPerMinute(): number | null {
  const now = Date.now()
  while (readyTimes.length && now - readyTimes[0]! > 3 * 60_000) readyTimes.shift()
  if (readyTimes.length < 6) return null
  const span = now - readyTimes[0]!
  return span < 15_000 ? null : (readyTimes.length / span) * 60_000
}

const HOPELESS = new Set(['age', 'region', 'removed', 'private', 'premium'])

function apply(batch: StreamStatus[]): void {
  const before = readyStore.get()
  const now0 = Date.now()
  for (const x of batch) if ((x.state === 'ready' || x.state === 'cached') && before[x.ref] !== 'ready' && before[x.ref] !== 'cached') readyTimes.push(now0)
  if (readyTimes.length > 3000) readyTimes.splice(0, readyTimes.length - 3000)
  readyStore.set((s) => {
    const next = { ...s }
    for (const x of batch) next[x.ref] = x.state
    return next
  })

  const now = new Date().toISOString()
  const patches = new Map<string, (t: PlaylistTrack) => PlaylistTrack>()
  const switchTo: { from: string; to: string }[] = []
  for (const x of batch) {
    // Plays: the recording index keeps that (no need to rewrite the playlist); only a song
    // that was marked as failing is updated.
    if (x.state === 'ready' || x.state === 'cached' || x.state === 'checked')
      patches.set(x.ref, (t) => (t.check && !t.check.ok ? { ...t, check: { ok: true, at: now } } : t))
    else if (x.state === 'unavailable' && x.problem && HOPELESS.has(x.problem)) {
      patches.set(x.ref, (t) => {
        // Automatically matched with a back-up left: use it.
        const alt = !t.manual && t.origin ? t.alts?.[0] : undefined
        if (alt) {
          switchTo.push({ from: t.ref, to: alt })
          return { ...t, ref: alt, alts: t.alts!.slice(1), check: undefined, artworkUrl: t.artworkUrl }
        }
        return { ...t, check: { ok: false, why: x.problem, at: now } }
      })
    }
  }
  playlists.patchByRef(patches)
  // Check the back-ups we switched to.
  if (switchTo.length) void api.stream.prepare([...new Set(switchTo.map((s) => s.to))], 3)
}

let started = false
/** Listens to the engine and sends it the current settings. Call once at start. */
export function startReadiness(): void {
  if (started) return
  started = true
  api.stream.onStatus(apply)
  const send = () => {
    const p = settingsStore.get().playback
    void api.stream.configure({ smart: p.smart, limitMB: p.cacheMB, mode: p.mode, adaptive: p.adaptive, paused: p.paused, keep: p.keepSongs })
  }
  send()
  let last = JSON.stringify(settingsStore.get().playback)
  settingsStore.subscribe(() => {
    const now = JSON.stringify(settingsStore.get().playback)
    if (now !== last) {
      last = now
      send()
    }
  })
}

/** Asks the engine where these songs stand (when a playlist opens). */
export async function refreshReadiness(refs: string[]): Promise<void> {
  const r = await api.stream.readiness(refs)
  readyStore.set((s) => {
    const next = { ...s }
    for (const x of r) next[x.ref] = x.state
    return next
  })
}

/** Streamable references of a list of entries, in order. */
export const streamRefs = (tracks: PlaylistTrack[]) => tracks.map((t) => t.ref).filter((r) => r.startsWith('yt:') || r.startsWith('sc:'))

// ---- the playlists you've used, most recent first --------------------------------

const RECENT_KEY = 'stash.recentPlaylists.v1'
function recentIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 20) : []
  } catch {
    return []
  }
}

export function notePlaylistOpened(id: string): void {
  if (!id) return
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentIds().filter((x) => x !== id)].slice(0, 20)))
  } catch {
    /* storage full: not important */
  }
}

/** Songs of the playlist you used before this one (only checked in the background, lowest priority). */
export function otherPlaylistRefs(currentId: string): string[] {
  const all = playlistsStore.get().playlists
  for (const id of recentIds()) {
    if (id === currentId) continue
    const p = all.find((x) => x.id === id)
    if (p) return streamRefs(p.tracks)
  }
  return []
}
