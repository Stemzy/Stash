import type { LibraryItem } from '@shared/types/library'
import { api } from '@/shared/api'
import { createStore, useStore } from '@/shared/lib/store'
import { jobsStore } from '@/entities/job/model'
import { player } from './model'

// The Library's list of playable files, kept in sync with finished downloads.

export const libraryStore = createStore<{ items: LibraryItem[]; loaded: boolean }>({ items: [], loaded: false })
export const useLibrary = () => useStore(libraryStore)

type LibraryTab = 'video' | 'audio' | 'playlists'
const TAB_KEY = 'stash.libraryTab.v1'
const savedTab = (): LibraryTab => {
  try {
    const v = localStorage.getItem(TAB_KEY)
    return v === 'audio' || v === 'playlists' || v === 'video' ? v : 'video'
  } catch {
    return 'video'
  }
}

/** Which Library tab is showing. Remembered across restarts, so Library opens where you left it. */
export const libraryTabStore = createStore<LibraryTab>(savedTab())
export const useLibraryTab = () => useStore(libraryTabStore)
libraryTabStore.subscribe(() => {
  try {
    localStorage.setItem(TAB_KEY, libraryTabStore.get())
  } catch {
    /* not saved: opens on Videos next time */
  }
})

/**
 * Pressing Library in the sidebar: back to the main view of the tab you were last on
 * (out of a video you're watching or a playlist you opened). Music keeps playing.
 */
export const libraryHomeStore = createStore(0)

let inflight: Promise<void> | null = null
export function reloadLibrary(): Promise<void> {
  inflight ??= api.library
    .list()
    .then((items) => {
      libraryStore.set({ items, loaded: true })
      player.forget(new Set(items.map((i) => i.id)))
    })
    .finally(() => (inflight = null))
  return inflight
}

// Refresh when a download finishes or a finished one is removed.
let lastKey = ''
jobsStore.subscribe(() => {
  const key = jobsStore
    .get()
    .filter((j) => j.status === 'completed' && !j.simulated)
    .map((j) => j.id)
    .join(',')
  if (key !== lastKey) {
    lastKey = key
    void reloadLibrary()
  }
})
