import { net } from 'electron'
import { rankMatches, detectPlaylist, searchQuery, type ImportPreview, type ImportResult, type ImportTrack, type WantedSong } from '../../../shared/stream'
import type { SpotifyPlaylistSummary } from '../../../shared/types/accounts'
import { validateMediaUrl } from '../../lib/validate'
import { SpotifyHttpError, SpotifyNotConnected, isSpotifyConnected, spotifyGet } from '../spotify/auth'
import { parseSearch, parseSpotifyEmbed, parseYtdlpPlaylist, smallestUsefulImage, spotifyApiTrack, type ParsedList } from './parsers'
import { ToolMissingError, ytdlpEach, ytdlpJson } from './ytdlp'
import { noteRateLimit, rateLimitedUntil, recordingIndex } from './engine'
import { songKey } from './recording-index'

// Reading a pasted playlist link into a list of songs, and finding Spotify
// songs on YouTube. Every link is checked again here before anything is fetched.

const MAX_TRACKS = 2000

const fail = (message: string): ImportResult => ({ ok: false, message })

export async function readPlaylist(input: unknown): Promise<ImportResult> {
  const check = validateMediaUrl(input)
  if (!check.ok || !check.url) return fail('That link doesn’t look right.')
  const found = detectPlaylist(check.url)
  if (!found) return fail('That link isn’t a playlist from YouTube, YouTube Music, SoundCloud or Spotify.')
  try {
    if (found.service === 'spotify') return await readSpotify(found.id)
    if (found.service === 'apple') return fail('Apple Music links are coming in the next update.')
    const extra = ['--yes-playlist', '--playlist-end', String(MAX_TRACKS)]
    // YouTube lists are read quickly (titles only); SoundCloud needs each song's details.
    if (found.service !== 'soundcloud') extra.push('--flat-playlist')
    const j = await ytdlpJson(extra, check.url, found.service === 'soundcloud' ? 240_000 : 90_000)
    const list = parseYtdlpPlaylist(j, found.service)
    if (!list.tracks.length) return fail('No playable songs were found in that playlist. Is it public?')
    return { ok: true, preview: { service: found.service, ...list } }
  } catch (e) {
    if (e instanceof ToolMissingError) return fail('yt-dlp is missing. Check Settings → Media tools.')
    return fail(friendly(e))
  }
}

function friendly(e: unknown): string {
  const m = e instanceof Error ? e.message : ''
  if (/private|sign in|login|members/i.test(m)) return 'That playlist is private. Make it public or unlisted and try again.'
  if (/does not exist|not found|404|unavailable/i.test(m)) return 'That playlist couldn’t be found. It may have been deleted.'
  if (/timed out|timeout|network|resolve|connect/i.test(m)) return 'Couldn’t reach the site. Check your internet connection.'
  return 'Couldn’t read that playlist. Try again in a moment.'
}

// ---- Spotify --------------------------------------------------------------------

async function readSpotify(id: string): Promise<ImportResult> {
  const connected = await isSpotifyConnected()
  if (id === 'liked') {
    if (!connected) return fail('Connect your Spotify account to import Liked Songs.')
    return { ok: true, preview: { service: 'spotify', name: 'Liked Songs (Spotify)', ...(await apiPaged('/me/tracks?limit=50')) } }
  }
  const [kind, sid] = id.split('/') as ['playlist' | 'album', string]
  if (connected) {
    try {
      return { ok: true, preview: await readSpotifyApi(kind, sid) }
    } catch (e) {
      if (!(e instanceof SpotifyHttpError) && !(e instanceof SpotifyNotConnected)) throw e
      // Not your playlist (Spotify only lets apps read your own in full): use the public page below.
    }
  }
  const page = await readSpotifyEmbed(kind, sid)
  if (!page) return fail('Couldn’t read that Spotify playlist. Is it public?')
  const preview: ImportPreview = { service: 'spotify', ...page }
  if (page.tracks.length >= 100)
    preview.note = connected
      ? 'Spotify only shares the first 100 songs of playlists you don’t own.'
      : 'Spotify’s public page shows the first 100 songs. Connect Spotify to import all of your own playlists.'
  return { ok: true, preview }
}

async function readSpotifyEmbed(kind: string, id: string): Promise<ParsedList | null> {
  const r = await net.fetch(`https://open.spotify.com/embed/${kind}/${id}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36', 'Accept-Language': 'en' }
  })
  if (!r.ok) return null
  const html = (await r.text()).slice(0, 8 * 1024 * 1024)
  const list = parseSpotifyEmbed(html)
  return list && list.tracks.length ? list : null
}

async function readSpotifyApi(kind: 'playlist' | 'album', id: string): Promise<ImportPreview> {
  if (kind === 'album') {
    const a = await spotifyGet(`/albums/${id}`)
    const cover = smallestUsefulImage(a.images)
    const first = (a.tracks as Record<string, unknown>) ?? {}
    const rest = typeof first.next === 'string' ? await apiPaged(`/albums/${id}/tracks?limit=50&offset=50`, cover) : { tracks: [] }
    const tracks = [...((first.items as unknown[]) ?? []).flatMap((x) => spotifyApiTrack(x, cover) ?? []), ...rest.tracks]
    return { service: 'spotify', name: String(a.name ?? 'Album').slice(0, 300), coverUrl: cover, tracks }
  }
  const meta = await spotifyGet(`/playlists/${id}?fields=name,description,images`)
  const items = await apiPaged(`/playlists/${id}/items?limit=50`)
  return {
    service: 'spotify',
    name: String(meta.name ?? 'Spotify playlist').slice(0, 300),
    description: typeof meta.description === 'string' && meta.description ? meta.description.replace(/<[^>]*>/g, '').slice(0, 300) : undefined,
    coverUrl: smallestUsefulImage(meta.images),
    tracks: items.tracks
  }
}

/** Follows Spotify's "next" pages (50 at a time) up to MAX_TRACKS songs. */
async function apiPaged(first: string, cover?: string): Promise<{ tracks: ImportTrack[]; coverUrl?: string }> {
  const tracks: ImportTrack[] = []
  let path: string | null = first
  while (path && tracks.length < MAX_TRACKS) {
    const page = await spotifyGet(path)
    for (const x of (page.items as unknown[]) ?? []) {
      const t = spotifyApiTrack(x, cover)
      if (t && !tracks.some((y) => y.ref === t.ref)) tracks.push(t)
    }
    const next = typeof page.next === 'string' ? page.next : null
    path = next?.startsWith('https://api.spotify.com/v1/') ? next.slice('https://api.spotify.com/v1'.length) : null
  }
  return { tracks, coverUrl: tracks[0]?.artworkUrl }
}

/** The signed-in user's Spotify playlists, for picking one to import. */
export async function mySpotifyPlaylists(): Promise<SpotifyPlaylistSummary[]> {
  const me = await spotifyGet('/me')
  const out: SpotifyPlaylistSummary[] = []
  let path: string | null = '/me/playlists?limit=50'
  while (path && out.length < 500) {
    const page = await spotifyGet(path)
    for (const x of (page.items as unknown[]) ?? []) {
      const p = x as Record<string, unknown>
      const id = typeof p?.id === 'string' && /^[A-Za-z0-9]{22}$/.test(p.id) ? p.id : null
      if (!id) continue
      const owner = (p.owner as Record<string, unknown>)?.id
      const count = ((p.items ?? p.tracks) as Record<string, unknown> | undefined)?.total
      out.push({
        id,
        name: String(p.name ?? 'Playlist').slice(0, 200),
        coverUrl: smallestUsefulImage(p.images),
        total: typeof count === 'number' ? count : undefined,
        full: owner === me.id || p.collaborative === true
      })
    }
    const next = typeof page.next === 'string' ? page.next : null
    path = next?.startsWith('https://api.spotify.com/v1/') ? next.slice('https://api.spotify.com/v1'.length) : null
  }
  return out
}

// ---- finding songs on YouTube -------------------------------------------------------
//
// Matches are kept in the shared recording index (across restarts and playlists):
// by Spotify track ID, or by the exact title + main artist with a length within
// 2 s. A song in two playlists, or the same recording on an album and a single,
// is searched for once. Searches asked for at about the same time share one
// yt-dlp process (up to five).

type Match = { ref: string; artworkUrl: string; alts: string[] }
const toMatch = (ids: string[]): Match | null =>
  ids.length ? { ref: `yt:${ids[0]}`, artworkUrl: `https://i.ytimg.com/vi/${ids[0]}/mqdefault.jpg`, alts: ids.slice(1, 3).map((id) => `yt:${id}`) } : null

const inFlight = new Map<string, Promise<string[]>>()
const SEARCH_GROUP = Math.max(1, Math.min(8, Number(process.env.STASH_MATCH_BATCH ?? 5) || 5))
/** yt-dlp processes searching at once (each takes up to SEARCH_GROUP waiting searches when it starts). */
const SEARCH_WORKERS = 3
type Waiting = { target: string; resolve: (j: Record<string, unknown>) => void; reject: (e: unknown) => void }
const waiting: Waiting[] = []
let searching = 0
let searchTimer: ReturnType<typeof setTimeout> | undefined

function search(target: string): Promise<Record<string, unknown>> {
  if (SEARCH_GROUP === 1) return ytdlpJson(['--flat-playlist'], target, 45_000)
  return new Promise((resolve, reject) => {
    waiting.push({ target, resolve, reject })
    // A moment's wait lets searches asked for together share a worker.
    if (!searchTimer) searchTimer = setTimeout(pumpSearches, 30)
  })
}

/** Thrown while YouTube has asked us to slow down: the song is tried again after the pause. */
export class RateLimited extends Error {
  constructor(public retryAfterMs: number) {
    super('rate limited')
  }
}
const limitedLine = (l: string) => /429|too many requests|not a bot/i.test(l)

function pumpSearches(): void {
  searchTimer = undefined
  const pause = rateLimitedUntil() - Date.now()
  if (pause > 0) {
    // Waiting searches go out after the pause, not during it.
    searchTimer = setTimeout(pumpSearches, pause + 100)
    return
  }
  while (searching < SEARCH_WORKERS && waiting.length) {
    searching++
    void searchGroup(waiting.splice(0, SEARCH_GROUP)).finally(() => {
      searching--
      pumpSearches()
    })
  }
}

async function searchGroup(group: Waiting[]): Promise<void> {
  const single = (w: Waiting) =>
    ytdlpJson(['--flat-playlist'], w.target, 45_000).then(w.resolve, (e: unknown) => {
      if (e instanceof Error && limitedLine(e.message)) {
        noteRateLimit()
        w.reject(new RateLimited(rateLimitedUntil() - Date.now()))
      } else w.reject(e)
    })
  if (group.length === 1) return single(group[0]!)
  // The same search twice in one group: both get the answer.
  const open = new Map<string, Waiting[]>()
  for (const w of group) {
    const q = w.target.replace(/^ytsearch\d*:/, '')
    open.set(q, [...(open.get(q) ?? []), w])
  }
  let limited = false
  try {
    await ytdlpEach(['--flat-playlist'], group.map((w) => w.target), 45_000 * group.length, (j) => {
      // A search's answer is named after the search itself.
      const q = typeof j.id === 'string' ? j.id : typeof j.title === 'string' ? j.title : ''
      const ws = open.get(q)
      if (!ws) return
      open.delete(q)
      for (const w of ws) w.resolve(j)
    }, (line) => {
      if (limitedLine(line)) limited = true
    })
  } catch (e) {
    for (const ws of open.values()) for (const w of ws) w.reject(e)
    return
  }
  // Asked to slow down: everything unanswered waits for the pause (no more requests now).
  if (limited) {
    noteRateLimit()
    const wait = rateLimitedUntil() - Date.now()
    for (const ws of open.values()) for (const w of ws) w.reject(new RateLimited(wait))
    return
  }
  // Anything else without an answer gets one more try on its own (that also gives the real error).
  for (const ws of open.values()) for (const w of ws) void single(w)
}

/**
 * Finds one song on YouTube. Returns the best upload plus up to two good
 * back-ups (so a song that won't play can switch instantly), or null.
 */
export async function matchSong(want: unknown, excludeRaw: unknown = []): Promise<Match | null> {
  // Videos that already failed to play for this song (so the next-best one is picked).
  const exclude = new Set(Array.isArray(excludeRaw) ? excludeRaw.filter((x): x is string => typeof x === 'string' && /^yt:[A-Za-z0-9_-]{11}$/.test(x)).map((x) => x.slice(3)).slice(0, 20) : [])
  if (!want || typeof want !== 'object') return null
  const w = want as Record<string, unknown>
  const song: WantedSong = {
    title: typeof w.title === 'string' ? w.title.slice(0, 300) : '',
    artist: typeof w.artist === 'string' ? w.artist.slice(0, 200) : undefined,
    durationSec: typeof w.durationSec === 'number' && w.durationSec > 0 && w.durationSec < 86_400 ? w.durationSec : undefined
  }
  const origin = typeof w.origin === 'string' && /^sp:[A-Za-z0-9]{22}$/.test(w.origin) ? w.origin : undefined
  if (!song.title.trim()) return null
  const ix = recordingIndex()
  const key = songKey(song.title, song.artist)
  let ids = ix.match(origin, key, song.durationSec)
  // Every saved choice already failed for this song: search again for more.
  if (ids && !ids.some((id) => !exclude.has(id))) ids = undefined
  if (!ids) {
    // The same recording asked for twice at once (a song in a playlist twice, or on an album
    // and a single) is searched for once.
    const flight = `${key}|${song.durationSec ?? ''}`
    let p = inFlight.get(flight)
    if (!p) {
      p = (async () => {
        const j = await search(`ytsearch6:${searchQuery(song)}`)
        // Empty slots mean the search page didn't load: a failure to retry, not "no such song".
        if (Array.isArray(j.entries) && j.entries.length > 0 && j.entries.every((e) => e == null)) throw new Error('search failed')
        return rankMatches(song, parseSearch(j)).map((x) => x.id)
      })()
      inFlight.set(flight, p)
      void p.catch(() => undefined).finally(() => inFlight.delete(flight))
    }
    ids = await p
    if (ids.length) ix.setMatch(origin, key, ids, song.durationSec)
  }
  // Uploads already known not to play (age-restricted, removed…) are skipped for the next best.
  const plays = (id: string) => {
    const v = ix.verdict(`yt:${id}`)
    return !v || v === 'ok'
  }
  return toMatch(ids.filter((id) => !exclude.has(id) && plays(id)))
}
