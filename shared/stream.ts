// Streamed songs: how a song is referred to, and how a found YouTube result is
// judged against the song we're looking for. Shared by main and renderer;
// pure functions only.

/**
 * Where a playlist song's audio is.
 *   local:<library id>     a downloaded file
 *   yt:<video id>          a YouTube / YouTube Music video, streamed
 *   sc:<user>/<track>      a SoundCloud track, streamed (or sc:tracks/<number>)
 *   sp:<spotify id>        a Spotify song not matched to YouTube yet (can't play)
 */
export type SongRef =
  | { kind: 'local'; id: string }
  | { kind: 'yt'; id: string }
  | { kind: 'sc'; path: string }
  | { kind: 'sp'; id: string }

const YT_ID = /^[A-Za-z0-9_-]{11}$/
const SC_PATH = /^(?:[A-Za-z0-9_-]{1,100}\/[A-Za-z0-9_-]{1,200}|tracks\/\d{1,15})$/
const SP_ID = /^[A-Za-z0-9]{22}$/
const LOCAL_ID = /^[0-9a-f-]{36}$/

/** Strictly checks a reference. Anything not exactly one of the shapes above is rejected. */
export function parseRef(ref: unknown): SongRef | null {
  if (typeof ref !== 'string' || ref.length > 260) return null
  const i = ref.indexOf(':')
  const kind = ref.slice(0, i)
  const rest = ref.slice(i + 1)
  if (kind === 'local' && LOCAL_ID.test(rest)) return { kind, id: rest }
  if (kind === 'yt' && YT_ID.test(rest)) return { kind, id: rest }
  if (kind === 'sc' && SC_PATH.test(rest) && !rest.startsWith('sets/')) return { kind, path: rest }
  if (kind === 'sp' && SP_ID.test(rest)) return { kind, id: rest }
  return null
}

/** Songs that can be streamed right now (not files, not unmatched Spotify songs). */
export const isStreamRef = (ref: string) => {
  const r = parseRef(ref)
  return r?.kind === 'yt' || r?.kind === 'sc'
}

/** The page a streamed song is played from (built only from a checked reference, never from input). */
export function sourceUrl(ref: string): string | null {
  const r = parseRef(ref)
  if (r?.kind === 'yt') return `https://www.youtube.com/watch?v=${r.id}`
  if (r?.kind === 'sc') return r.path.startsWith('tracks/') ? `https://api.soundcloud.com/${r.path}` : `https://soundcloud.com/${r.path}`
  return null
}

export const STREAM_SCHEME = 'app-stream'
/** URL the player loads; the main process turns it into audio. */
export const streamUrl = (ref: string) => `${STREAM_SCHEME}://a/${encodeURIComponent(ref)}`

// ---- matching -----------------------------------------------------------------

export interface WantedSong {
  title: string
  artist?: string
  durationSec?: number
}

export interface Candidate {
  id: string
  title: string
  channel?: string
  durationSec?: number
}

/** Words that mean "a different version" when they're in the result but not in the song we want. */
const VERSION_WORDS = ['live', 'cover', 'remix', 'sped up', 'speed up', 'slowed', 'reverb', 'nightcore', 'karaoke', 'instrumental', '8d', 'acoustic', 'mashup', 'bass boosted', 'reaction', 'tutorial', 'lesson', 'piano version']

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9Ѐ-ӿ぀-ヿ一-鿿가-힯]+/g, ' ')
    .trim()
}

/** The main part of a title: without "(feat. …)", "[Official Video]", " - Remastered 2011" etc. */
export function coreTitle(s: string): string {
  return normalize(
    s
      .replace(/\((?:feat|ft|with)\.?[^)]*\)|\[(?:feat|ft)\.?[^\]]*\]/gi, ' ')
      .replace(/\s+(?:feat|ft)\.?\s.*$/i, ' ')
      .replace(/\s+-\s+(?:remaster(?:ed)?|\d{4} remaster(?:ed)?|single version|radio edit|mono|stereo).*$/i, ' ')
  )
}

function words(s: string): Set<string> {
  return new Set(normalize(s).split(' ').filter((w) => w.length > 1 || /\d/.test(w)))
}

/**
 * How well a YouTube result fits the song (higher is better, about 0–100).
 * Title words and artist count most; length must be close; versions we didn't
 * ask for (live, sped up…) are pushed down; official uploads get a small boost.
 */
export function scoreCandidate(want: WantedSong, c: Candidate): number {
  const wantTitle = coreTitle(want.title)
  const titleWords = [...words(wantTitle)]
  const have = normalize(`${c.title} ${c.channel ?? ''}`)
  const haveWords = words(have)
  if (titleWords.length === 0) return 0

  const titleHit = titleWords.filter((w) => haveWords.has(w)).length / titleWords.length
  let score = titleHit * 50

  const artists = (want.artist ?? '')
    .split(/,|&| x | and |feat\.?|ft\.?/i)
    .map((a) => normalize(a))
    .filter(Boolean)
  if (artists.length) {
    const main = artists[0]!
    if (have.includes(main)) score += 25
    else if ([...words(main)].some((w) => w.length > 2 && haveWords.has(w))) score += 12
  } else score += 10

  if (want.durationSec && c.durationSec) {
    const diff = Math.abs(want.durationSec - c.durationSec)
    score += diff <= 3 ? 20 : diff <= 8 ? 14 : diff <= 15 ? 6 : diff <= 30 ? -6 : -30
  }

  const wantRaw = normalize(want.title)
  for (const w of VERSION_WORDS) {
    const re = new RegExp(`(^| )${w}( |$)`)
    if (re.test(normalize(c.title)) && !re.test(wantRaw)) score -= 22
  }

  const ch = (c.channel ?? '').toLowerCase()
  if (ch.endsWith(' - topic')) score += 8 // YouTube Music's official audio uploads
  if (/official (audio|music video|video|lyric)/i.test(c.title)) score += 4
  if (/vevo$/i.test(ch)) score += 4
  return Math.round(score)
}

/** Below this, no result is trusted and the song is marked "not found". */
export const MATCH_THRESHOLD = 55

/** Every result good enough to use, best first (the first is the match, the rest are back-ups). */
export function rankMatches(want: WantedSong, candidates: Candidate[]): { id: string; score: number }[] {
  return candidates
    .filter((c) => YT_ID.test(c.id))
    .map((c) => ({ id: c.id, score: scoreCandidate(want, c) }))
    .filter((x) => x.score >= MATCH_THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i)
}

export function bestMatch(want: WantedSong, candidates: Candidate[]): { id: string; score: number } | null {
  let best: { id: string; score: number } | null = null
  for (const c of candidates) {
    if (!YT_ID.test(c.id)) continue
    const s = scoreCandidate(want, c)
    if (!best || s > best.score) best = { id: c.id, score: s }
  }
  return best && best.score >= MATCH_THRESHOLD ? best : null
}

/** The search sent to YouTube for a song (plain text; passed to yt-dlp as one argument). */
export function searchQuery(want: WantedSong): string {
  const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  const q = `${want.artist ? clean(want.artist.split(',')[0]!) + ' - ' : ''}${clean(want.title)}`
  return q.slice(0, 200)
}

// ---- playlist links -------------------------------------------------------------

export type ImportService = 'youtube' | 'ytmusic' | 'soundcloud' | 'spotify' | 'apple'

export interface ImportTrack {
  /** yt:/sc: when it can be streamed straight away; sp: when it must be matched first. */
  ref: string
  title: string
  artist?: string
  durationSec?: number
  artworkUrl?: string
}

export interface ImportPreview {
  service: ImportService
  name: string
  description?: string
  coverUrl?: string
  tracks: ImportTrack[]
  /** The playlist has more songs than we could read (e.g. Spotify's public page shows 100). */
  totalOnService?: number
  note?: string
}

export type ImportResult = { ok: true; preview: ImportPreview } | { ok: false; message: string }

/** What kind of playlist link this is (checked again in main before anything is fetched). */
export function detectPlaylist(url: string): { service: ImportService; id: string } | null {
  let u: URL
  try {
    u = new URL(url.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '')
  if (host === 'music.youtube.com' || host === 'youtube.com') {
    const list = u.searchParams.get('list')
    if (list && /^[A-Za-z0-9_-]{2,64}$/.test(list)) return { service: host === 'music.youtube.com' ? 'ytmusic' : 'youtube', id: list }
    return null
  }
  if (host === 'soundcloud.com' || host === 'on.soundcloud.com') {
    const m = u.pathname.match(/^\/([A-Za-z0-9_-]{1,100})\/(sets\/[A-Za-z0-9_-]{1,200}|likes|tracks|popular-tracks)\/?$/)
    if (m) return { service: 'soundcloud', id: `${m[1]}/${m[2]}` }
    if (host === 'on.soundcloud.com' && /^\/[A-Za-z0-9]{3,40}\/?$/.test(u.pathname)) return { service: 'soundcloud', id: u.pathname.replace(/\//g, '') }
    return null
  }
  if (host === 'open.spotify.com') {
    const m = u.pathname.match(/^\/(?:intl-[a-z-]+\/)?(playlist|album)\/([A-Za-z0-9]{22})\/?$/)
    if (m) return { service: 'spotify', id: `${m[1]}/${m[2]}` }
    if (/^\/(?:intl-[a-z-]+\/)?collection\/tracks\/?$/.test(u.pathname)) return { service: 'spotify', id: 'liked' }
    return null
  }
  if (host === 'music.apple.com') {
    if (/\/(playlist|album)\//.test(u.pathname)) return { service: 'apple', id: u.pathname }
    return null
  }
  return null
}

// ---- why a song wouldn't play ---------------------------------------------------

export type StreamProblem = 'age' | 'region' | 'removed' | 'private' | 'bot' | 'premium' | 'network' | 'blocked' | 'unknown'

/** Sorts yt-dlp's error text into a reason we can explain (and decide whether another match is worth trying). */
export function classifyStreamError(message: string): StreamProblem {
  const m = message.toLowerCase()
  if (/confirm your age|age.restricted|inappropriate for some users/.test(m)) return 'age'
  if (/not available in your country|geo.?restrict|blocked it in your country|not made this video available in your country/.test(m)) return 'region'
  if (/not a bot|confirm you.?re not a bot/.test(m)) return 'bot'
  if (/private video|this video is private|private playlist/.test(m)) return 'private'
  if (/premium|members.only|join this channel|go\+|preview only/.test(m)) return 'premium'
  if (/video unavailable|has been removed|no longer available|does not exist|account .* terminated|copyright/.test(m)) return 'removed'
  if (/timed out|timeout|unable to connect|network|getaddrinfo|connection (reset|refused)|temporary failure/.test(m)) return 'network'
  if (/http error 403|forbidden|http error 429|too many requests/.test(m)) return 'blocked'
  return 'unknown'
}

/** Problems where a different upload of the same song will probably play. */
export const TRY_ANOTHER_MATCH: StreamProblem[] = ['age', 'region', 'removed', 'private', 'premium', 'blocked', 'unknown']

export const PROBLEM_TEXT: Record<StreamProblem, string> = {
  age: 'This video is age-restricted on YouTube, so it can’t play without signing in.',
  region: 'This song isn’t available in your country.',
  removed: 'This video was removed from YouTube.',
  private: 'This video is private.',
  bot: 'YouTube asked to confirm you’re not a bot. Try again in a few minutes.',
  premium: 'This song is only for paying members of the site.',
  network: 'Couldn’t reach the site. Check your internet connection.',
  blocked: 'The site refused to send the audio. Try again in a moment.',
  unknown: 'The stream wasn’t available. Try again in a moment.'
}

/** A link to one song (for linking a song by hand): YouTube / YouTube Music video, or a SoundCloud track. */
export function trackRefFromLink(input: string): string | null {
  let u: URL
  try {
    u = new URL(input.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '')
  let id: string | null = null
  if (host === 'youtube.com' || host === 'music.youtube.com') id = u.pathname === '/watch' ? u.searchParams.get('v') : (u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1] ?? null)
  else if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0] ?? null
  if (id) return parseRef(`yt:${id}`) ? `yt:${id}` : null
  if (host === 'soundcloud.com') {
    const m = u.pathname.match(/^\/([A-Za-z0-9_-]{1,100})\/([A-Za-z0-9_-]{1,200})\/?$/)
    if (m && !['sets', 'likes', 'tracks', 'albums', 'reposts', 'popular-tracks'].includes(m[2]!)) return `sc:${m[1]}/${m[2]}`
  }
  return null
}

/** Short reasons for a song row. */
export const PROBLEM_SHORT: Record<StreamProblem, string> = {
  age: 'Age-restricted on YouTube',
  region: 'Not available in your country',
  removed: 'Removed from YouTube',
  private: 'Private video',
  bot: 'YouTube is asking for a check',
  premium: 'Members only',
  network: 'Couldn’t connect',
  blocked: 'Refused by the site',
  unknown: 'Won’t play'
}
