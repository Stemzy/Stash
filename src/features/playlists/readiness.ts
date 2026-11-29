import type { ReadyState, StreamStatus } from '@shared/types/playback'
import { api } from '@/shared/api'
import { createStore, useStore } from '@/shared/lib/store'
import { settingsStore } from '@/entities/settings/model'
import { playlists, type PlaylistTrack } from './model'

// How ready each streamed song is this session (from the preparation engine),
// plus what's worth remembering across restarts: whether an upload plays.
//
// When a validation finds that an automatically matched upload can't play
// (age-restricted, removed…), the song switches to the next saved back-up
// right away (before you ever press play) and that one gets checked too.
// Songs you linked yourself are never switched.

export const readyStore = createStore<Record<string, ReadyState>>({})
export const useReadiness = () => useStore(readyStore)

const HOPELESS = new Set(['age', 'region', 'removed', 'private', 'premium'])

function apply(batch: StreamStatus[]): void {
  readyStore.set((s) => {
    const next = { ...s }
    for (const x of batch) next[x.ref] = x.state
    return next
  })

  const now = new Date().toISOString()
  const patches = new Map<string, (t: PlaylistTrack) => PlaylistTrack>()
  const switchTo: { from: string; to: string }[] = []
  for (const x of batch) {
    if (x.state === 'ready' || x.state === 'cached')
      patches.set(x.ref, (t) => (t.check?.ok ? t : { ...t, check: { ok: true, at: now } }))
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
    void api.stream.configure({ smart: p.smart, limitMB: p.cacheMB })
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
