// Music playback state. One <audio> element for the whole app, so music keeps
// playing while you move between pages. Video uses its own element in the
// Library page and pauses the music when it starts.

import type { LibraryItem } from '@shared/types/library'
import { createStore, useStore } from '@/shared/lib/store'
import { api } from '@/shared/api'
import { analyse, liveStore } from './live'

export interface PlayerState {
  current?: LibraryItem
  /** The list "Next" and "Previous" move through (the Music list when you pressed play). */
  queue: LibraryItem[]
  /** What that list is called (shown in Now Playing's list panel): "Music", a playlist's name… */
  queueName?: string
  playing: boolean
  /** Waiting for audio (a streamed song being fetched, or buffering). */
  loading: boolean
  time: number
  duration: number
  volume: number
  muted: boolean
  error: boolean
  shuffle: boolean
  /** off: stop at the end of the list; all: start the list again; one: repeat this song. */
  repeat: 'off' | 'all' | 'one'
}

// Storage key from before the app was renamed to Stash; kept so saved settings carry over.
const VOL_KEY = 'downloader.volume'
const savedVol = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(VOL_KEY) ?? 'null') as { volume?: number; muted?: boolean; shuffle?: boolean; repeat?: string } | null
    return {
      volume: typeof v?.volume === 'number' ? Math.min(1, Math.max(0, v.volume)) : 0.8,
      muted: !!v?.muted,
      shuffle: v?.shuffle === true,
      repeat: (v?.repeat === 'all' || v?.repeat === 'one' ? v.repeat : 'off') as PlayerState['repeat']
    }
  } catch {
    return { volume: 0.8, muted: false, shuffle: false, repeat: 'off' as const }
  }
})()

export const playerStore = createStore<PlayerState>({ queue: [], playing: false, loading: false, time: 0, duration: 0, error: false, ...savedVol })
export const usePlayer = () => useStore(playerStore)

const audio = new Audio()
audio.preload = 'metadata'
audio.crossOrigin = 'anonymous' // lets the moving background read the beat
audio.volume = savedVol.volume
audio.muted = savedVol.muted

const set = (p: Partial<PlayerState>) => playerStore.set((s) => ({ ...s, ...p }))

audio.addEventListener('play', () => {
  set({ playing: true })
  analyse(audio)
  if (liveStore.get().mode !== 'video') liveStore.set({ mode: 'music' })
})
audio.addEventListener('pause', () => {
  set({ playing: false })
  if (liveStore.get().mode === 'music') liveStore.set({ mode: 'none' })
})
audio.addEventListener('timeupdate', () => set({ time: audio.currentTime }))
// Loading: from asking for a song until it can actually play (or fails).
audio.addEventListener('loadstart', () => audio.src && set({ loading: true }))
// Development: how long from asking for a song to hearing it.
let askedAt = 0
audio.addEventListener('playing', () => {
  if (askedAt && import.meta.env.DEV) console.log(`[playback] started in ${Math.round(performance.now() - askedAt)}ms`)
  askedAt = 0
})
// A streamed song stalling mid-play (not after a seek) tells background preparation to back off.
let seekedAt = 0
let lastStall = 0
audio.addEventListener('seeking', () => (seekedAt = performance.now()))
audio.addEventListener('waiting', () => {
  set({ loading: true })
  const now = performance.now()
  if (playerStore.get().current?.id.includes(':') && audio.currentTime > 0.5 && now - seekedAt > 1500 && now - lastStall > 10_000) {
    lastStall = now
    void api.stream.rebuffer()
  }
})
for (const ev of ['canplay', 'playing', 'error', 'emptied']) audio.addEventListener(ev, () => playerStore.get().loading && set({ loading: false }))
audio.addEventListener('durationchange', () => set({ duration: isFinite(audio.duration) ? audio.duration : 0 }))
audio.addEventListener('error', () => set({ error: true, playing: false }))
audio.addEventListener('ended', () => {
  if (playerStore.get().repeat === 'one') {
    audio.currentTime = 0
    void audio.play().catch(() => undefined)
    return
  }
  const to = step(1)
  if (to) player.play(to)
  else set({ playing: false, time: 0 })
})

// The order Next/Previous follow: the list as shown, or shuffled (current song first).
let order: string[] = []
function rebuildOrder(): void {
  const { queue, current, shuffle } = playerStore.get()
  const ids = queue.map((t) => t.id)
  if (!shuffle) {
    order = ids
    return
  }
  const rest = ids.filter((id) => id !== current?.id)
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[rest[i], rest[j]] = [rest[j]!, rest[i]!]
  }
  order = current ? [current.id, ...rest] : rest
}

/** The song `dir` steps away in play order (wrapping when Repeat is on), if any. */
function step(dir: 1 | -1): LibraryItem | undefined {
  const { queue, current, repeat } = playerStore.get()
  if (!queue.length) return undefined
  if (order.length !== queue.length || (current && !order.includes(current.id))) rebuildOrder()
  let i = current ? order.indexOf(current.id) + dir : 0
  if (i >= order.length || i < 0) {
    if (repeat !== 'all') return undefined
    if (dir === 1 && playerStore.get().shuffle) rebuildOrder() // a fresh shuffle each time round
    i = dir === 1 ? 0 : order.length - 1
  }
  return queue.find((t) => t.id === order[i])
}

/** Called by the video player so music and video never play at once. */
let onMusicStart: (() => void) | undefined
export function setOnMusicStart(fn: (() => void) | undefined): void {
  onMusicStart = fn
}

/** Exact playback position (seconds), read every frame by the lyrics (the store updates ~4×/s). */
export const playbackTime = (): number => audio.currentTime

export const player = {
  play(track: LibraryItem, queue?: LibraryItem[], queueName = 'Music') {
    const s = playerStore.get()
    onMusicStart?.()
    if (s.current?.id === track.id && !s.error) {
      // Same song from a different list (e.g. a playlist): Next/Previous now follow that list.
      if (queue) {
        set({ queue, queueName })
        rebuildOrder()
      }
      void audio.play()
      return
    }
    askedAt = performance.now()
    audio.src = track.mediaUrl
    set({ current: track, queue: queue ?? s.queue, queueName: queue ? queueName : s.queueName, time: 0, duration: track.durationSec ?? 0, error: false })
    if (queue) rebuildOrder() // a new list was chosen
    void audio.play().catch(() => undefined)
  },
  toggle() {
    const s = playerStore.get()
    if (!s.current) return
    if (audio.paused) {
      onMusicStart?.()
      void audio.play().catch(() => undefined)
    } else audio.pause()
  },
  pause: () => audio.pause(),
  seek(sec: number) {
    if (isFinite(sec)) audio.currentTime = Math.max(0, Math.min(sec, audio.duration || sec))
  },
  next() {
    const to = step(1)
    if (to) player.play(to)
  },
  previous() {
    // Like most players: restart the song unless it just began.
    if (audio.currentTime > 3) return player.seek(0)
    const to = step(-1)
    if (to) player.play(to)
    else player.seek(0)
  },
  /** Whether Next would go anywhere (for greying the button out). */
  hasNext: () => !!step(1),
  toggleShuffle() {
    set({ shuffle: !playerStore.get().shuffle })
    rebuildOrder()
    persistVolume()
  },
  /** off → all → one → off */
  cycleRepeat() {
    const r = playerStore.get().repeat
    set({ repeat: r === 'off' ? 'all' : r === 'all' ? 'one' : 'off' })
    persistVolume()
  },
  setVolume(v: number) {
    audio.volume = Math.min(1, Math.max(0, v))
    audio.muted = audio.volume === 0
    persistVolume()
    set({ volume: audio.volume, muted: audio.muted })
  },
  toggleMute() {
    audio.muted = !audio.muted
    persistVolume()
    set({ muted: audio.muted })
  },
  stop() {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    set({ current: undefined, playing: false, time: 0, duration: 0, error: false })
  },
  /** A track was deleted or moved: stop if it's the one playing. */
  /** Drops downloaded songs whose files are gone. Streamed songs (ids like "yt:…") aren't files, so they stay. */
  forget(ids: Set<string>) {
    const s = playerStore.get()
    const keep = (id: string) => ids.has(id) || id.includes(':')
    if (s.current && !keep(s.current.id)) player.stop()
    set({ queue: s.queue.filter((t) => keep(t.id)) })
  }
}

function persistVolume() {
  try {
    const { shuffle, repeat } = playerStore.get()
    localStorage.setItem(VOL_KEY, JSON.stringify({ volume: audio.volume, muted: audio.muted, shuffle, repeat }))
  } catch {
    /* not critical */
  }
}
