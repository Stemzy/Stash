import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { StreamProblem } from '../../../shared/stream'

// One recording index for the whole app, kept across restarts (no Electron here,
// so it's tested on its own). Two kinds of information, kept apart:
//
//   stable   what a recording is and how it behaves: which upload a song was
//            matched to (and the back-ups), whether it played the last time it
//            was checked, when it was last played and how often.
//            → index.json, written in batches.
//   temporary  the signed audio address yt-dlp found for an upload (inside
//            yt-dlp's trimmed info for it), which expires after a few hours.
//            → sources/<key>.<expiry>.json, one small file each, deleted once
//            expired. Addresses only, never audio.
//
// Several playlists with the same song share all of this: it's keyed by the
// upload (yt:/sc:) and, for matches, by the Spotify track ID or by the exact
// title + artist + length (never by a looser guess, so remixes, live versions,
// remasters and edits stay separate).

export type Verdict = 'ok' | StreamProblem

export interface RecordingInfo {
  /** Last validation result and when (ms). */
  v?: Verdict
  at?: number
  /** Last played (ms) and how many times. */
  lp?: number
  n?: number
}

export interface MatchInfo {
  /** Ranked YouTube ids, best first. */
  ids: string[]
  at: number
  /** Song length the match was made for (seconds), for the title/artist key. */
  d?: number
}

export interface SavedSource {
  expires: number
  /** yt-dlp's (trimmed) info for the upload: also handed back to yt-dlp to fetch the audio. */
  info: Record<string, unknown>
}

interface IndexFile {
  v: 1
  recs: Record<string, RecordingInfo>
  matches: Record<string, MatchInfo>
}

const DAY = 86_400_000
/** How long a validation stays trusted. */
export const VALID_FOR: Record<string, number> = { ok: 14 * DAY, removed: 30 * DAY, private: 14 * DAY, age: 7 * DAY, region: 7 * DAY, premium: 7 * DAY }

/** Same recording, exactly: normalized title + main artist (length is compared separately). */
export function songKey(title: string, artist?: string): string {
  const norm = (s: string) => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const main = (artist ?? '').split(/,|&| x | feat\.?| ft\.?/i)[0] ?? ''
  return `q:${norm(main)}|${norm(title)}`
}

export class RecordingIndex {
  private data: IndexFile = { v: 1, recs: {}, matches: {} }
  private timer: ReturnType<typeof setTimeout> | undefined
  private dirty = false
  /** Saved addresses on disk: key → { file, expires }. */
  private sources = new Map<string, { file: string; expires: number }>()
  stats = { matchesReused: 0, validationsReused: 0, sourcesRestored: 0, sourcesReused: 0, expired: 0, writes: 0 }

  constructor(
    private dir: string,
    private now: () => number = Date.now
  ) {}

  private get file() {
    return join(this.dir, 'index.json')
  }
  private get srcDir() {
    return join(this.dir, 'sources')
  }

  load(): void {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<IndexFile>
      if (raw && raw.v === 1 && raw.recs && raw.matches) this.data = { v: 1, recs: raw.recs, matches: raw.matches }
    } catch {
      /* first run or unreadable: start empty */
    }
    // Forget very old entries so the file stays small.
    const cutoff = this.now() - 180 * DAY
    for (const [k, r] of Object.entries(this.data.recs)) if ((r.lp ?? r.at ?? 0) < cutoff) delete this.data.recs[k]
    for (const [k, m] of Object.entries(this.data.matches)) if (m.at < cutoff) delete this.data.matches[k]
    try {
      for (const f of readdirSync(this.srcDir)) {
        const m = f.match(/^([a-f0-9]{20})\.(\d{10,13})\.json$/)
        if (!m || Number(m[2]) <= this.now()) {
          rmSync(join(this.srcDir, f), { force: true })
          if (m) this.stats.expired++
          continue
        }
        this.sources.set(m[1]!, { file: join(this.srcDir, f), expires: Number(m[2]) })
      }
    } catch {
      /* none yet */
    }
  }

  // ---- recordings --------------------------------------------------------------

  rec(ref: string): RecordingInfo | undefined {
    return this.data.recs[ref]
  }

  /** The last validation, if it's still trusted. */
  verdict(ref: string): Verdict | undefined {
    const r = this.data.recs[ref]
    if (!r?.v || !r.at) return undefined
    return this.now() - r.at < (VALID_FOR[r.v] ?? DAY) ? r.v : undefined
  }

  setVerdict(ref: string, v: Verdict): void {
    // Passing trouble (network, rate limits) says nothing about the recording.
    if (v !== 'ok' && !VALID_FOR[v]) return
    const r = (this.data.recs[ref] ??= {})
    if (r.v === v && r.at && this.now() - r.at < DAY) return
    r.v = v
    r.at = this.now()
    this.saveSoon()
  }

  /** Forget the last validation (the user asked to check again). */
  clearVerdict(ref: string): void {
    const r = this.data.recs[ref]
    if (!r?.v) return
    delete r.v
    delete r.at
    this.saveSoon()
  }

  played(ref: string): void {
    const r = (this.data.recs[ref] ??= {})
    r.lp = this.now()
    r.n = (r.n ?? 0) + 1
    this.saveSoon()
  }

  // ---- matches --------------------------------------------------------------------

  /** A saved match: by Spotify track ID first, else the same title + artist with a length within 2 s. */
  match(origin: string | undefined, key: string, durationSec?: number): string[] | undefined {
    const byId = origin ? this.data.matches[origin] : undefined
    if (byId) {
      this.stats.matchesReused++
      return byId.ids
    }
    const byKey = this.data.matches[key]
    if (byKey && (byKey.d === undefined || durationSec === undefined || Math.abs(byKey.d - durationSec) <= 2)) {
      this.stats.matchesReused++
      return byKey.ids
    }
    return undefined
  }

  setMatch(origin: string | undefined, key: string, ids: string[], durationSec?: number): void {
    const m: MatchInfo = { ids: ids.slice(0, 6), at: this.now(), d: durationSec }
    if (origin) this.data.matches[origin] = m
    this.data.matches[key] = m
    this.saveSoon()
  }

  // ---- temporary audio addresses --------------------------------------------------------

  saveSource(key: string, s: SavedSource): void {
    try {
      mkdirSync(this.srcDir, { recursive: true })
      const old = this.sources.get(key)
      const file = join(this.srcDir, `${key}.${Math.round(s.expires)}.json`)
      writeFileSync(file, JSON.stringify(s.info))
      if (old && old.file !== file) rmSync(old.file, { force: true })
      this.sources.set(key, { file, expires: s.expires })
      this.stats.writes++
    } catch {
      /* disk full or read-only: it just won't survive a restart */
    }
  }

  /** A saved, not yet expired address. */
  source(key: string): SavedSource | undefined {
    const s = this.sources.get(key)
    if (!s) return undefined
    if (s.expires <= this.now()) {
      this.dropSource(key)
      this.stats.expired++
      return undefined
    }
    try {
      return { expires: s.expires, info: JSON.parse(readFileSync(s.file, 'utf8')) as Record<string, unknown> }
    } catch {
      this.dropSource(key)
      return undefined
    }
  }

  hasSource(key: string): boolean {
    const s = this.sources.get(key)
    return !!s && s.expires > this.now()
  }

  dropSource(key: string): void {
    const s = this.sources.get(key)
    if (!s) return
    this.sources.delete(key)
    rmSync(s.file, { force: true })
  }

  /** The saved info file, for `yt-dlp --load-info-json` (skips a fresh lookup). */
  sourceFile(key: string): string | undefined {
    const s = this.sources.get(key)
    return s && s.expires > this.now() ? s.file : undefined
  }

  // ---- saving -------------------------------------------------------------------------

  private saveSoon(): void {
    this.dirty = true
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 1500)
  }

  /** Writes the index now (atomically: a temp file, then a rename). Safe to call on quit. */
  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.dirty) return
    this.dirty = false
    try {
      mkdirSync(this.dir, { recursive: true })
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.data))
      renameSync(tmp, this.file)
      this.stats.writes++
    } catch {
      /* try again next time */
    }
  }

  size(): { recordings: number; matches: number; sources: number } {
    // Matches are filed under the title/artist key (and the Spotify id too): count recordings once.
    return { recordings: Object.keys(this.data.recs).length, matches: Object.keys(this.data.matches).filter((k) => k.startsWith('q:')).length, sources: this.sources.size }
  }

  clearSources(): void {
    for (const k of [...this.sources.keys()]) this.dropSource(k)
  }
}
