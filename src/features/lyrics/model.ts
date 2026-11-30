import type { Lyrics } from '@shared/lyrics'
import type { LibraryItem } from '@shared/types/library'
import { api } from '@/shared/api'
import { createStore, useStore } from '@/shared/lib/store'
import { settingsStore } from '@/entities/settings/model'
import { playerStore } from '@/features/player/model'

// Lyrics for the songs you play: asked for as a song starts (and the next one a
// little later), so Now Playing has them the moment it opens. Kept for the session;
// the main process keeps them on disk.

export type LyricsState = { status: 'loading' } | { status: 'ready'; lyrics: Lyrics } | { status: 'none' } | { status: 'error'; at: number }

export const lyricsStore = createStore<Record<string, LyricsState>>({})

const isMusic = (item: LibraryItem) => item.kind === 'audio'

function want(item: LibraryItem | undefined): void {
  if (!item || !isMusic(item) || !settingsStore.get().lyrics) return
  const have = lyricsStore.get()[item.id]
  // Couldn't reach LRCLIB: try again after a minute.
  if (have && !(have.status === 'error' && Date.now() - have.at > 60_000)) return
  lyricsStore.set((s) => ({ ...s, [item.id]: { status: 'loading' } }))
  void api.lyrics
    .get({ title: item.title, artist: item.creator, durationSec: item.durationSec })
    .then((r) => {
      const next: LyricsState = !r.ok
        ? { status: 'error', at: Date.now() }
        : r.lyrics && (r.lyrics.synced || r.lyrics.plain)
          ? { status: 'ready', lyrics: r.lyrics }
          : { status: 'none' }
      lyricsStore.set((s) => ({ ...s, [item.id]: next }))
    })
    .catch(() => lyricsStore.set((s) => ({ ...s, [item.id]: { status: 'error', at: Date.now() } })))
}

let lastId = ''
let nextTimer: ReturnType<typeof setTimeout> | undefined
playerStore.subscribe(() => {
  const { current } = playerStore.get()
  if (!current || current.id === lastId) return
  lastId = current.id
  want(current)
  clearTimeout(nextTimer)
  nextTimer = setTimeout(() => {
    const q = playerStore.get().queue
    const i = q.findIndex((x) => x.id === lastId)
    want(i >= 0 ? q[i + 1] : undefined)
  }, 8000)
})

// Turning lyrics on while a song plays: fetch them now.
settingsStore.subscribe(() => {
  const cur = playerStore.get().current
  if (cur && settingsStore.get().lyrics) want(cur)
})

/** Lyrics state for a song (asks for them if nobody has yet). */
export function useLyrics(item: LibraryItem | null | undefined): LyricsState | null {
  const all = useStore(lyricsStore)
  if (!item || !isMusic(item)) return null
  return all[item.id] ?? null
}
