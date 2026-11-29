import type { LibraryItem } from '@shared/types/library'
import { PROBLEM_TEXT, TRY_ANOTHER_MATCH, parseRef, streamUrl } from '@shared/stream'
import { api } from '@/shared/api'
import { libraryStore } from '@/features/player/library'
import { player, playerStore } from '@/features/player/model'
import { settingsStore } from '@/entities/settings/model'
import { nowPlaying } from '@/features/player/NowPlaying'
import { notify } from '@/shared/ui/toast'
import { libraryIdOf, playlists, playlistsStore, type PlaylistTrack } from './model'

export type TrackState = 'ok' | 'missing' | 'finding' | 'notfound' | 'unavailable'

export interface ResolvedTrack {
  track: PlaylistTrack
  /** Something the player can play (a downloaded file or a stream), or undefined. */
  item?: LibraryItem
  state: TrackState
}

const SERVICE: Record<string, string> = { yt: 'YouTube', sc: 'SoundCloud' }

/** A streamed song in the shape the player uses (its id is the song reference). */
export function streamItem(t: PlaylistTrack): LibraryItem {
  return {
    id: t.ref,
    kind: 'audio',
    title: t.title,
    creator: t.artist,
    durationSec: t.durationSec,
    thumbnailUrl: t.artworkUrl,
    extractor: SERVICE[t.ref.slice(0, 2)] ?? 'Stream',
    ext: 'stream',
    sizeBytes: 0,
    addedAt: t.addedAt,
    mediaUrl: streamUrl(t.ref)
  }
}

export const isStreamItem = (item: { id: string }) => item.id.includes(':')

/** Matches playlist entries to something playable: Library files, or streams. */
export function resolve(tracks: PlaylistTrack[], items: LibraryItem[] = libraryStore.get().items): ResolvedTrack[] {
  const byId = new Map(items.map((i) => [i.id, i]))
  return tracks.map((track) => {
    const localId = libraryIdOf(track.ref)
    if (localId) {
      const item = byId.get(localId)
      return { track, item, state: item ? 'ok' : 'missing' }
    }
    const r = parseRef(track.ref)
    // Checked and found not to play (and no back-up left): don't try it.
    if ((r?.kind === 'yt' || r?.kind === 'sc') && track.check?.ok === false) return { track, state: 'unavailable' }
    if (r?.kind === 'yt' || r?.kind === 'sc') return { track, item: streamItem(track), state: 'ok' }
    if (r?.kind === 'sp') return { track, state: track.unmatched ? 'notfound' : 'finding' }
    return { track, state: 'missing' }
  })
}

/**
 * Plays a list of playlist entries (skipping ones that can't play), starting at
 * `from` or the first song; `shuffle` turns shuffle on and starts on a random song.
 */
export function playTracks(tracks: PlaylistTrack[], opts: { from?: string; shuffle?: boolean; open?: boolean; name?: string } = {}): boolean {
  const list = resolve(tracks).flatMap((r) => (r.item ? [r.item] : []))
  if (list.length === 0) return false
  if (opts.shuffle && !playerStore.get().shuffle) player.toggleShuffle()
  const fromId = opts.from ? (libraryIdOf(opts.from) ?? opts.from) : null
  const start = (fromId && list.find((i) => i.id === fromId)) || (opts.shuffle ? list[Math.floor(Math.random() * list.length)]! : list[0]!)
  player.play(start, list, opts.name ?? 'Playlist')
  if (opts.open !== false) nowPlaying.open()
  return true
}

// Upcoming songs are prepared as soon as one starts: the very next one fully (its
// audio fetched, so it starts at once), the rest looked up and checked.
let lastFor = ''
let handled = ''
playerStore.subscribe(() => {
  const { current, queue, error } = playerStore.get()
  if (!current) return
  if (error && isStreamItem(current) && handled !== current.id) {
    handled = current.id
    void recover(current)
    return
  }
  // Only once this song is actually playing: preparing the next one earlier would compete with it.
  const { playing, loading } = playerStore.get()
  if (!playing || loading || lastFor === current.id) return
  lastFor = current.id
  const { lookahead, smart } = settingsStore.get().playback
  if (!smart) return
  const i = queue.findIndex((q) => q.id === current.id)
  const upcoming = queue.slice(i + 1, i + 1 + lookahead).filter(isStreamItem).map((q) => q.id)
  if (upcoming[0]) void api.stream.prepare([upcoming[0]], 1)
  if (upcoming.length > 1) void api.stream.prepare(upcoming.slice(1), 2)
})

/** A song you're likely to click (hovered): look it up now (P3). */
export function prepare(ref: string): void {
  if (!ref.startsWith('yt:') && !ref.startsWith('sc:')) return
  if (!settingsStore.get().playback.smart) return
  void api.stream.prepare([ref], 3)
}

/** Videos that failed for a Spotify song, so another try picks a different one. */
const tried = new Map<string, string[]>()

/**
 * A streamed song wouldn't play. If it came from Spotify, try the next-best
 * YouTube upload (up to twice) and save it in the playlist. Otherwise, or if
 * that doesn't help, say why and move on to the next song.
 */
async function recover(cur: LibraryItem): Promise<void> {
  const why = (await api.stream.why(cur.id)) ?? 'unknown'
  const found = playlistsStore
    .get()
    .playlists.flatMap((p) => p.tracks.filter((t) => t.ref === cur.id && t.origin).map((t) => ({ pid: p.id, track: t })))
  const first = found[0]
  if (first && TRY_ANOTHER_MATCH.includes(why)) {
    const origin = first.track.origin!
    const list = tried.get(origin) ?? []
    if (list.length < 2) {
      list.push(cur.id)
      tried.set(origin, list)
      notify({ tone: 'info', title: 'Trying another version…', body: `“${cur.title}” wouldn’t play, so Stash is switching to a different upload.` })
      // Back-ups saved when the song was matched: no new search needed.
      const saved = (first.track.alts ?? []).filter((a) => !list.includes(a))
      const r = saved.length
        ? { ok: true as const, match: { ref: saved[0]!, artworkUrl: `https://i.ytimg.com/vi/${saved[0]!.slice(3)}/mqdefault.jpg`, alts: saved.slice(1) } }
        : await api.stream.match({ title: first.track.title, artist: first.track.artist, durationSec: first.track.durationSec }, list)
      if (r.ok && r.match) {
        const nextRef = r.match.ref
        for (const f of found) playlists.replaceTrack(f.pid, cur.id, { ref: nextRef, alts: r.match.alts, artworkUrl: f.track.artworkUrl ?? r.match.artworkUrl })
        const item = streamItem({ ...first.track, ref: nextRef })
        const s = playerStore.get()
        if (s.current?.id === cur.id) player.play(item, s.queue.map((q) => (q.id === cur.id ? item : q)), s.queueName)
        return
      }
    }
  }
  notify({ tone: 'error', title: 'Couldn’t play this song', body: PROBLEM_TEXT[why] })
  // In a list, keep the music going.
  setTimeout(() => {
    const s = playerStore.get()
    if (s.current?.id === cur.id && s.error && player.hasNext()) player.next()
  }, 1500)
}
