import { app, net } from 'electron'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LYRICS_THRESHOLD, cleanArtist, cleanTitle, lyricsQueries, scoreLyrics, toLyrics, type Lyrics, type LyricsAnswer, type LyricsCandidate, type Wanted } from '../../../shared/lyrics'

// Lyrics from LRCLIB (lrclib.net): free, no account, time-synced where it can.
//
// Finding the right lyrics, cheapest and most exact first:
//   1. /api/get with title, artist and length (and album when known): LRCLIB's own
//      exact match, which allows ±2 s on the length and prefers synced lyrics.
//   2. /api/search by title and artist; our own scoring picks the best result
//      (title and artist words, length within a few seconds, synced first, no
//      live/remix version unless asked for).
//   3. /api/search with free words, for names that don't split cleanly.
// At most a handful of requests per song, never more than one at a time, and
// every answer (including "none") is kept on disk, so a song is asked for once.
// Only the song's title, artist, album and length are sent.

const API = 'https://lrclib.net/api'
const DIR = () => join(app.getPath('userData'), 'lyrics')
const FOUND_FOR = 60 * 86_400_000
const NONE_FOR = 3 * 86_400_000

class Unavailable extends Error {}

let userAgent = ''
const ua = () => (userAgent ||= `Stash/${app.getVersion()} (personal music player)`)

async function call(path: string, params: Record<string, string>): Promise<unknown> {
  const url = `${API}${path}?${new URLSearchParams(params).toString()}`
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 8000)
  try {
    const r = await net.fetch(url, { headers: { 'User-Agent': ua(), Accept: 'application/json' }, signal: ctl.signal })
    if (r.status === 404) return null
    if (!r.ok) throw new Unavailable(`HTTP ${r.status}`) // 503 = busy: try again another time
    const text = await r.text()
    return text.length > 2_000_000 ? null : (JSON.parse(text) as unknown)
  } catch (e) {
    throw e instanceof Unavailable ? e : new Unavailable('network')
  } finally {
    clearTimeout(timer)
  }
}

const asCandidate = (v: unknown): LyricsCandidate | null => {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const s = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : null)
  return {
    id: typeof o.id === 'number' ? o.id : undefined,
    trackName: s(o.trackName, 300),
    artistName: s(o.artistName, 300),
    albumName: s(o.albumName, 300),
    duration: typeof o.duration === 'number' ? o.duration : null,
    instrumental: o.instrumental === true,
    plainLyrics: s(o.plainLyrics, 100_000),
    syncedLyrics: s(o.syncedLyrics, 200_000)
  }
}

function best(want: Wanted, list: LyricsCandidate[]): LyricsCandidate | null {
  let top: LyricsCandidate | null = null
  let topScore = LYRICS_THRESHOLD
  for (const c of list) {
    const s = scoreLyrics(want, c)
    if (s > topScore) {
      top = c
      topScore = s
    }
  }
  return top
}

async function lookUp(want: Wanted & { album?: string }): Promise<Lyrics | null> {
  const queries = lyricsQueries(want.title, want.artist)
  if (!queries.length) {
    const t = cleanTitle(want.title)
    if (!t) return null
    queries.push({ track: t, artist: '' })
  }
  const dur = want.durationSec ? String(Math.round(want.durationSec)) : ''
  // 1. Exact.
  for (const q of queries.slice(0, 2)) {
    if (!q.artist || !dur) continue
    const params: Record<string, string> = { track_name: q.track, artist_name: q.artist, duration: dur }
    if (want.album) params.album_name = want.album
    const c = asCandidate(await call('/get', params))
    if (c && scoreLyrics({ ...want, title: q.track, artist: q.artist }, c) > LYRICS_THRESHOLD) return toLyrics(c, want)
  }
  // 2. Search by fields, then 3. by words.
  for (const q of queries.slice(0, 2)) {
    const params: Record<string, string> = q.artist ? { track_name: q.track, artist_name: q.artist } : { track_name: q.track }
    const list = ((await call('/search', params)) as unknown[] | null) ?? []
    const c = best({ ...want, title: q.track, artist: q.artist || want.artist }, (Array.isArray(list) ? list : []).slice(0, 30).flatMap((x) => asCandidate(x) ?? []))
    if (c) return toLyrics(c, want)
  }
  const q = queries[0]!
  const list = ((await call('/search', { q: `${q.artist} ${q.track}`.trim() })) as unknown[] | null) ?? []
  const c = best({ ...want, title: q.track, artist: q.artist || want.artist }, (Array.isArray(list) ? list : []).slice(0, 30).flatMap((x) => asCandidate(x) ?? []))
  return c ? toLyrics(c, want) : null
}

// ---- cache (one small file per song) ----------------------------------------------------

const keyOf = (w: Wanted & { album?: string }) =>
  createHash('sha1')
    .update(`${cleanArtist(w.artist ?? '').toLowerCase()}|${cleanTitle(w.title).toLowerCase()}|${w.durationSec ? Math.round(w.durationSec / 2) : ''}`)
    .digest('hex')
    .slice(0, 24)

async function cached(key: string): Promise<{ lyrics: Lyrics | null } | null> {
  try {
    const c = JSON.parse(await readFile(join(DIR(), `${key}.json`), 'utf8')) as { at: number; lyrics: Lyrics | null }
    const age = Date.now() - c.at
    return age < (c.lyrics ? FOUND_FOR : NONE_FOR) ? { lyrics: c.lyrics } : null
  } catch {
    return null
  }
}

async function remember(key: string, lyrics: Lyrics | null): Promise<void> {
  try {
    await mkdir(DIR(), { recursive: true })
    const file = join(DIR(), `${key}.json`)
    await writeFile(`${file}.tmp`, JSON.stringify({ at: Date.now(), lyrics }))
    await rename(`${file}.tmp`, file)
  } catch {
    /* not kept: asked again next time */
  }
}

// One song at a time; the same song asked for twice shares the answer.
const inFlight = new Map<string, Promise<LyricsAnswer>>()
let chain: Promise<unknown> = Promise.resolve()

/** Lyrics for a song (checked input from the app). ok:false = LRCLIB couldn't be reached; try later. */
export function findLyrics(raw: unknown): Promise<LyricsAnswer> {
  if (!raw || typeof raw !== 'object') return Promise.resolve({ ok: true, lyrics: null })
  const o = raw as Record<string, unknown>
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '')
  const want = {
    title: str(o.title, 300),
    artist: str(o.artist, 200) || undefined,
    album: str(o.album, 300) || undefined,
    durationSec: typeof o.durationSec === 'number' && o.durationSec >= 1 && o.durationSec <= 3600 ? o.durationSec : undefined
  }
  if (!want.title) return Promise.resolve({ ok: true, lyrics: null })
  const key = keyOf(want)
  const have = inFlight.get(key)
  if (have) return have
  const job = (async (): Promise<LyricsAnswer> => {
    const c = await cached(key)
    if (c) return { ok: true, lyrics: c.lyrics }
    const run = chain.then(() => lookUp(want))
    chain = run.catch(() => undefined)
    try {
      const lyrics = await run
      void remember(key, lyrics)
      return { ok: true, lyrics }
    } catch {
      return { ok: false }
    }
  })()
  inFlight.set(key, job)
  void job.finally(() => inFlight.delete(key))
  return job
}
