// Lyrics: reading time-synced lyrics (LRC), cleaning song names for a search, and
// picking the right result. Pure (no Electron, no React), so it's tested on its own.

export interface LyricWord {
  /** Start, in seconds. */
  t: number
  text: string
}

export interface LyricLine {
  /** Start, in seconds. */
  t: number
  /** Empty for an instrumental break. */
  text: string
  /** Word timings, when the lyrics have them (enhanced LRC). */
  words?: LyricWord[]
}

export interface Lyrics {
  /** Time-synced lines, or null when only plain text is known (or the timing doesn't fit this upload). */
  synced: LyricLine[] | null
  plain: string | null
  instrumental: boolean
  /** Length of the recording the lyrics were made for (seconds). */
  durationSec?: number
  source: 'LRCLIB'
  /** The provider's id for the lyrics. */
  id?: number
}

export type LyricsAnswer = { ok: true; lyrics: Lyrics | null } | { ok: false }

/**
 * Does this text have actual words? Instrumental placeholders ("♪", "(Instrumental)",
 * "[Music]", "…") don't count.
 */
export function hasWords(text: string | null | undefined): boolean {
  if (!text) return false
  const t = text
    .replace(/[♪♫♬♩🎵🎶]/gu, ' ')
    .replace(/[([{]?\b(instrumental|music|musical break|interlude|intro|outro|solo|no lyrics)\b[)\]}]?/giu, ' ')
  return /[\p{L}\p{N}]/u.test(t)
}

/**
 * The lines to show in time with the song, or null when there's nothing worth showing:
 * no timing, timing made for a different length of recording (it would drift), or no
 * actual words. Placeholder lines ("♪") become instrumental breaks.
 */
export function usableLines(lyrics: Lyrics | null | undefined, audioDurationSec?: number): LyricLine[] | null {
  if (!lyrics?.synced) return null
  if (audioDurationSec && lyrics.durationSec && Math.abs(audioDurationSec - lyrics.durationSec) > 4) return null
  if (!lyrics.synced.some((l) => hasWords(l.text))) return null
  return lyrics.synced.map((l) => (hasWords(l.text) ? l : { t: l.t, text: '' }))
}

// ---- LRC ------------------------------------------------------------------------

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const WORD = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g
const secs = (m: string, s: string, f?: string) => Number(m) * 60 + Number(s) + (f ? Number(f) / 10 ** f.length : 0)

/**
 * Reads LRC text: `[mm:ss.xx]line`, several stamps on one line, the `[offset:±ms]`
 * tag, and enhanced LRC word stamps (`<mm:ss.xx>word`). Returns lines in time order.
 */
export function parseLrc(text: string): LyricLine[] {
  const out: LyricLine[] = []
  let offset = 0
  for (const raw of text.replace(/\r/g, '').split('\n').slice(0, 5000)) {
    const off = raw.match(/^\[offset:\s*([+-]?\d+)\]/i)
    if (off) {
      offset = Number(off[1]) / 1000
      continue
    }
    const stamps = [...raw.matchAll(STAMP)]
    if (!stamps.length || raw.trimStart().indexOf('[') !== 0) continue
    const body = raw.slice(stamps.at(-1)!.index! + stamps.at(-1)![0].length)
    // Word stamps: "<00:12.50>Hello <00:13.00>world"
    const marks = [...body.matchAll(WORD)]
    let words: LyricWord[] | undefined
    if (marks.length) {
      words = []
      marks.forEach((m, i) => {
        const end = i + 1 < marks.length ? marks[i + 1]!.index! : body.length
        const w = body.slice(m.index! + m[0].length, end)
        if (w.trim()) words!.push({ t: Math.max(0, secs(m[1]!, m[2]!, m[3]) - offset), text: w })
      })
      if (!words.length) words = undefined
    }
    const clean = body.replace(WORD, '').replace(/\s+/g, ' ').trim()
    for (const s of stamps) {
      // Metadata tags look like stamps only by accident ([ar:…] has no digits), so this is safe.
      const t = Math.max(0, secs(s[1]!, s[2]!, s[3]) - offset)
      out.push(words ? { t, text: clean, words } : { t, text: clean })
    }
  }
  out.sort((a, b) => a.t - b.t)
  // Collapse runs of empty lines (one break is enough).
  return out.filter((l, i) => l.text || i === 0 || out[i - 1]!.text)
}

/** The line playing at `time` (index), or -1 before the first. */
export function activeLine(lines: LyricLine[], time: number): number {
  let lo = 0
  let hi = lines.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid]!.t <= time) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

/**
 * How far through a line we are, as (word index, fraction of that word). Uses the
 * word stamps when there are any; otherwise spreads the line's time over its words
 * by their length (the next line's start, capped, is where it ends).
 */
export function lineProgress(line: LyricLine, next: LyricLine | undefined, time: number): { word: number; frac: number; words: string[] } {
  const words = line.words?.map((w) => w.text.trim()).filter(Boolean) ?? line.text.split(' ').filter(Boolean)
  if (!words.length) return { word: -1, frac: 0, words }
  if (line.words?.length) {
    const ws = line.words.filter((w) => w.text.trim())
    let i = 0
    while (i + 1 < ws.length && ws[i + 1]!.t <= time) i++
    const start = ws[i]!.t
    const end = i + 1 < ws.length ? ws[i + 1]!.t : Math.min(next?.t ?? start + 1.5, start + 1.5)
    return { word: i, frac: clamp01((time - start) / Math.max(0.05, end - start)), words }
  }
  // No word timings: estimate a singing pace (~0.09 s per letter, ≥ 0.7 s) and finish
  // a little before the next line, so the fill keeps up with the voice.
  const chars = words.reduce((a, w) => a + w.length, 0)
  const gap = (next?.t ?? line.t + 6) - line.t
  const end = line.t + Math.min(gap * 0.9, Math.max(0.7, chars * 0.09 + 0.3))
  const p = clamp01((time - line.t) / Math.max(0.2, end - line.t)) * chars
  let acc = 0
  for (let i = 0; i < words.length; i++) {
    const len = words[i]!.length
    if (p < acc + len) return { word: i, frac: (p - acc) / len, words }
    acc += len
  }
  return { word: words.length - 1, frac: 1, words }
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)

// ---- song names ------------------------------------------------------------------

const NOISE =
  /\b(official|video|audio|lyrics?|lyric video|visuali[sz]er|music video|mv|hd|hq|4k|1080p|720p|full song|explicit|clean|color coded|with lyrics|letra|paroles)\b/i

/** A title as a lyrics site would have it: no "(Official Video)", "[Lyrics]", "| …" or "feat. …". */
export function cleanTitle(title: string): string {
  let t = title.replace(/[\u0000-\u001f]/g, ' ')
  // Bracketed bits that are about the upload, not the song.
  t = t.replace(/[([【「][^)\]】」]*[)\]】」]/g, (m) => (NOISE.test(m) || /\b(feat\.?|ft\.?|prod\.?|remaster(ed)?)\b/i.test(m) ? ' ' : m))
  t = t.replace(/\s[|｜].*$/, ' ') // "Song | Album 2020"
  t = t.replace(/\s(?:feat\.?|ft\.?|featuring)\s.*$/i, ' ')
  t = t.replace(/\s-\s(?:\d{4}\s)?remaster(?:ed)?(?:\s\d{4})?(?:\sversion)?$/i, ' ')
  t = t.replace(/\s-\s(?:official|lyric|lyrics|audio|video)\b.*$/i, ' ')
  t = t.replace(/["“”]/g, '')
  return t.replace(/\s+/g, ' ').trim()
}

/** An artist as a lyrics site would have it: no " - Topic", "VEVO", "Official". */
export function cleanArtist(artist: string): string {
  return artist
    .replace(/\s-\sTopic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\b(official|music)\b$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The (title, artist) pairs worth asking for, best first. Uploads named
 * "Artist - Title" are split; the channel is used when nothing better is known.
 */
export function lyricsQueries(title: string, artist?: string): { track: string; artist: string }[] {
  const out: { track: string; artist: string }[] = []
  const add = (track: string, a: string) => {
    track = cleanTitle(track)
    a = cleanArtist(a)
    if (track && a && !out.some((q) => q.track.toLowerCase() === track.toLowerCase() && q.artist.toLowerCase() === a.toLowerCase())) out.push({ track, artist: a })
  }
  const dash = title.match(/^(.{1,80}?)\s[-–—]\s(.+)$/)
  const a = artist ? cleanArtist(artist) : ''
  if (dash) {
    const [left, right] = [dash[1]!.trim(), dash[2]!.trim()]
    // "Artist - Title" (the usual upload name), or "Title - Artist" when the channel says so.
    if (a && similarity(right, a) > similarity(left, a)) add(left, right)
    else add(right, left)
  }
  if (a) add(title, a)
  return out.slice(0, 3)
}

// ---- picking a result -------------------------------------------------------------------

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Share of words in common (0–1), ignoring case, accents and punctuation. */
export function similarity(a: string, b: string): number {
  // "ArcticMonkeys" (a channel name) is the same as "Arctic Monkeys".
  if (norm(a).replace(/ /g, '') === norm(b).replace(/ /g, '') && norm(a)) return 1
  const A = new Set(norm(a).split(' ').filter(Boolean))
  const B = new Set(norm(b).split(' ').filter(Boolean))
  if (!A.size || !B.size) return 0
  let hit = 0
  for (const w of A) if (B.has(w)) hit++
  return hit / Math.max(A.size, B.size) // both ways, so "Love" ≠ "Love Story"
}

const VERSIONS = ['live', 'remix', 'acoustic', 'sped up', 'slowed', 'instrumental', 'karaoke', 'demo', 'edit', 'version', 'mix', 'cover']

export interface LyricsCandidate {
  id?: number
  trackName?: string | null
  artistName?: string | null
  albumName?: string | null
  duration?: number | null
  instrumental?: boolean
  plainLyrics?: string | null
  syncedLyrics?: string | null
}

export interface Wanted {
  title: string
  artist?: string
  durationSec?: number
}

/** How well a result fits the song (higher is better), or -1 when it shouldn't be used at all. */
export function scoreLyrics(want: Wanted, c: LyricsCandidate): number {
  const title = cleanTitle(want.title)
  const t = similarity(cleanTitle(c.trackName ?? ''), title)
  if (t < 0.5) return -1
  let score = t * 40
  if (want.artist) {
    const mains = cleanArtist(want.artist).split(/,|&| x | and | feat\.? | ft\.? /i)
    const a = Math.max(...mains.map((m) => similarity(c.artistName ?? '', m)), similarity(c.artistName ?? '', want.artist))
    if (a < 0.34) return -1
    score += a * 30
  } else score += 10
  if (want.durationSec && c.duration) {
    const diff = Math.abs(c.duration - want.durationSec)
    if (diff > 15) return -1
    score += diff <= 2 ? 15 : diff <= 5 ? 8 : 0
  }
  // A version we didn't ask for (live, remix…) is a different recording.
  const wantRaw = norm(want.title)
  const haveRaw = norm(c.trackName ?? '')
  for (const v of VERSIONS) if (new RegExp(`(^| )${v}( |$)`).test(haveRaw) !== new RegExp(`(^| )${v}( |$)`).test(wantRaw)) score -= 20
  if (c.syncedLyrics) score += 12
  else if (c.plainLyrics) score += 4
  else if (!c.instrumental) return -1 // nothing to show
  return score
}

/** Below this, no result is trusted. */
export const LYRICS_THRESHOLD = 50

/**
 * Turns the chosen result into what the app shows. Timing is only used when the
 * result is (nearly) the same length as the song: otherwise it would drift.
 */
export function toLyrics(c: LyricsCandidate, want: Wanted): Lyrics {
  const fits = !want.durationSec || !c.duration || Math.abs(c.duration - want.durationSec) <= 3
  const synced = c.syncedLyrics && fits ? parseLrc(c.syncedLyrics) : null
  const plain = c.plainLyrics?.trim() || (c.syncedLyrics ? parseLrc(c.syncedLyrics).map((l) => l.text).join('\n').trim() : '') || null
  const words = !!synced?.some((l) => hasWords(l.text))
  return {
    synced: words ? synced : null,
    plain: hasWords(plain) ? plain : null,
    instrumental: (!!c.instrumental || (!words && !hasWords(plain))) && !words,
    durationSec: c.duration ?? undefined,
    source: 'LRCLIB',
    id: typeof c.id === 'number' ? c.id : undefined
  }
}
