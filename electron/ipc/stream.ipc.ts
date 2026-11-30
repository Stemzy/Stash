import { ipcMain } from 'electron'
import { findLyrics } from '../services/lyrics/lrclib'
import { IPC } from '../../shared/ipc-contract'
import { isStreamRef } from '../../shared/stream'
import type { PrepPriority } from '../../shared/types/playback'
import { RateLimited, matchSong, mySpotifyPlaylists, readPlaylist } from '../services/stream/readers'
import { cacheUsage, clearCache, configure, diagnostics, playbackStats, prepare, readiness, recheck, reportRebuffer, setActive, streamProblem } from '../services/stream/engine'
import { cancelSpotifySignIn, connectSpotify, disconnectSpotify, spotifyStatus, SpotifyNotConnected } from '../services/spotify/auth'

const refList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && isStreamRef(x)).slice(0, 5000) : [])
const priority = (v: unknown): PrepPriority => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 6 ? (v as PrepPriority) : 5)

export function registerStreamIpc(): void {
  ipcMain.handle(IPC.streamRead, (_e, url: unknown) => readPlaylist(url))
  ipcMain.handle(IPC.streamMatch, async (_e, song: unknown, exclude: unknown) => {
    try {
      return { ok: true as const, match: await matchSong(song, exclude) }
    } catch (e) {
      return e instanceof RateLimited ? { ok: false as const, retryAfterMs: Math.max(1000, e.retryAfterMs) } : { ok: false as const }
    }
  })
  ipcMain.handle(IPC.streamPrepare, (_e, refs: unknown, p: unknown) => prepare(refList(refs), priority(p)))
  ipcMain.handle(IPC.streamActive, (_e, refs: unknown, others: unknown) => setActive(refList(refs), refList(others)))
  ipcMain.handle(IPC.streamReadiness, (_e, refs: unknown) => readiness(refList(refs)))
  ipcMain.handle(IPC.streamConfigure, (_e, c: unknown) => configure(c && typeof c === 'object' ? (c as Record<string, unknown>) : {}))
  ipcMain.handle(IPC.streamCacheUsage, () => cacheUsage())
  ipcMain.handle(IPC.streamClearCache, () => clearCache())
  ipcMain.handle(IPC.streamStats, () => playbackStats())
  ipcMain.handle(IPC.streamDiagnostics, () => diagnostics())
  ipcMain.handle(IPC.lyricsGet, (_e, song: unknown) => findLyrics(song))
  ipcMain.handle(IPC.streamRecheck, (_e, refs: unknown) => recheck(refList(refs)))
  ipcMain.handle(IPC.streamRebuffer, () => reportRebuffer())
  ipcMain.handle(IPC.streamWhy, (_e, ref: unknown) => (typeof ref === 'string' && isStreamRef(ref) ? streamProblem(ref) : null))
  ipcMain.handle(IPC.spotifyStatus, () => spotifyStatus())
  ipcMain.handle(IPC.spotifyConnect, (_e, clientId: unknown) => connectSpotify(clientId))
  ipcMain.handle(IPC.spotifyCancel, () => cancelSpotifySignIn())
  ipcMain.handle(IPC.spotifyDisconnect, () => disconnectSpotify())
  ipcMain.handle(IPC.spotifyPlaylists, async () => {
    try {
      return { ok: true as const, playlists: await mySpotifyPlaylists() }
    } catch (e) {
      return { ok: false as const, message: e instanceof SpotifyNotConnected ? 'Connect Spotify first.' : 'Couldn’t load your Spotify playlists.' }
    }
  })
}
