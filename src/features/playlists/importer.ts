import type { ImportPreview } from '@shared/stream'
import { api } from '@/shared/api'
import { createStore, useStore } from '@/shared/lib/store'
import { notify } from '@/shared/ui/toast'
import { playlists, playlistsStore, type Playlist, type PlaylistTrack } from './model'
import { settingsStore } from '@/entities/settings/model'
import { streamRefs } from './readiness'

// Importing: the playlist is made straight away with every song in it. Songs
// from YouTube/SoundCloud play at once; Spotify songs are then looked up on
// YouTube in the background (a few at a time) and switch to playable as they're
// found. If the app closes midway, it carries on next time.

export interface MatchProgress {
  done: number
  total: number
  found: number
}

const progressStore = createStore<Record<string, MatchProgress>>({})
export const useMatchProgress = (id: string | undefined) => {
  const all = useStore(progressStore)
  return id ? all[id] : undefined
}

export function importPlaylist(preview: ImportPreview, url: string, name: string): Playlist {
  const now = new Date().toISOString()
  const tracks: PlaylistTrack[] = preview.tracks.map((t) => ({ ...t, addedAt: now }))
  const p = playlists.createImported(name || preview.name, preview.description ?? '', tracks, { service: preview.service, url })
  checkAfterImport(p.id)
  void matchPlaylist(p.id).then(() => checkAfterImport(p.id))
  return p
}

// Results are applied in batches (one save and one redraw per batch, not per song; under a second apart).
let patches = new Map<string, (t: PlaylistTrack) => PlaylistTrack>()
let patchTimer: ReturnType<typeof setTimeout> | undefined
function flushPatches(): void {
  clearTimeout(patchTimer)
  patchTimer = undefined
  const batch = patches
  patches = new Map()
  playlists.patchByRef(batch)
}
function queuePatch(ref: string, fn: (t: PlaylistTrack) => PlaylistTrack): void {
  patches.set(ref, fn)
  if (!patchTimer) patchTimer = setTimeout(flushPatches, 800)
}

const running = new Set<string>()
// Requests in flight at once. Stash's side groups searches that arrive together into
// one yt-dlp process (five each, at most three processes), and answers songs it has
// already matched (any playlist, any session) without searching.
const PARALLEL = 15

/** Looks up every not-yet-found Spotify song in a playlist on YouTube. */
export async function matchPlaylist(id: string): Promise<void> {
  if (running.has(id)) return
  const pending = () => playlistsStore.get().playlists.find((p) => p.id === id)?.tracks.filter((t) => t.ref.startsWith('sp:') && !t.unmatched) ?? []
  // The same Spotify song twice in a playlist is looked up once (both copies get the answer).
  const todo = [...new Map(pending().map((t) => [t.ref, t])).values()]
  if (!todo.length) return
  running.add(id)
  const progress: MatchProgress = { done: 0, total: todo.length, found: 0 }
  const show = () => progressStore.set((s) => ({ ...s, [id]: { ...progress } }))
  show()
  let failuresInARow = 0
  let stopped = false

  const worker = async () => {
    while (!stopped) {
      const t = todo.shift()
      if (!t) return
      // Deleted meanwhile (or the playlist was).
      if (!patches.has(t.ref) && !pending().some((x) => x.ref === t.ref)) continue
      const r = await api.stream.match({ title: t.title, artist: t.artist, durationSec: t.durationSec, origin: t.ref })
      if (!r.ok && r.retryAfterMs) {
        // YouTube asked to slow down: wait out the pause, then this song again (not a failure).
        todo.unshift(t)
        await new Promise((res) => setTimeout(res, Math.min(r.retryAfterMs!, 10 * 60_000)))
        continue
      }
      if (!r.ok) {
        // The search itself failed (offline?): leave the song for next time.
        if (++failuresInARow >= 4) stopped = true
        progress.done++
        show()
        continue
      }
      failuresInARow = 0
      const m = r.match
      if (m) {
        queuePatch(t.ref, (x) => ({ ...x, ref: m.ref, origin: t.ref, alts: m.alts, artworkUrl: x.artworkUrl ?? m.artworkUrl, unmatched: undefined }))
        progress.found++
      } else queuePatch(t.ref, (x) => ({ ...x, unmatched: true }))
      progress.done++
      show()
    }
  }

  await Promise.all(Array.from({ length: PARALLEL }, worker))
  flushPatches()
  running.delete(id)
  progressStore.set((s) => {
    const { [id]: _, ...rest } = s
    return rest
  })
  const name = playlistsStore.get().playlists.find((p) => p.id === id)?.name
  if (stopped) notify({ tone: 'error', title: 'Couldn’t reach YouTube', body: 'Some songs are still waiting to be found. Stash will try again next time.' })
  else if (name && progress.total >= 5)
    notify({ tone: progress.found === progress.total ? 'success' : 'info', title: `${name} is ready`, body: progress.found === progress.total ? `All ${progress.total} songs found.` : `${progress.found} of ${progress.total} songs found on YouTube.` })
}

/** "Prepare playlists on import": every playable song is checked in the background (lowest priority). */
function checkAfterImport(id: string): void {
  const { smart, onImport } = settingsStore.get().playback
  const p = playlistsStore.get().playlists.find((x) => x.id === id)
  if (smart && onImport && p) void api.stream.prepare(streamRefs(p.tracks), 5)
}

/** Gives songs marked "not found" another try. */
export function retryNotFound(id: string): void {
  playlistsStore.set((s) => ({
    ...s,
    playlists: s.playlists.map((p) => (p.id === id ? { ...p, tracks: p.tracks.map((t) => (t.unmatched ? { ...t, unmatched: undefined } : t)) } : p))
  }))
  void matchPlaylist(id)
}

/** On start: finish any imports that were cut short. */
export function resumeImports(): void {
  for (const p of playlistsStore.get().playlists) if (p.tracks.some((t) => t.ref.startsWith('sp:') && !t.unmatched)) void matchPlaylist(p.id)
}
