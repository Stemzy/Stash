import { app, net, protocol, webContents } from 'electron'
import { createHash } from 'node:crypto'
import { createReadStream, rmSync } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { STREAM_SCHEME, classifyStreamError, isStreamRef, sourceUrl, type StreamProblem } from '../../../shared/stream'
import type { PlaybackStats, PrepDiagnostics, PrepPriority, StreamStatus } from '../../../shared/types/playback'
import { TEMP_NAME } from '../../lib/paths'
import { run } from '../runner/runner'
import { baseArgs } from '../extractor/extractor'
import { streamTools, str, ytdlpJson } from './ytdlp'
import { Cancelled, Scheduler } from './scheduler'
import { Adaptive, type PrepMode } from './adaptive'
import { RecordingIndex } from './recording-index'

// The Playlist Preparation Engine: everything needed to play a streamed song
// (YouTube, SoundCloud), moved away from the moment you press play.
//
// Stages of a song (each only done when it's needed):
//   matched     it has an upload (yt:/sc:)                       — the playlist
//   validated   that upload played the last time it was checked  — recording index (kept 14 days)
//   ready       yt-dlp found its audio address (fresh)           — memory + index (until it expires)
//   cached      its audio is on disk (session buffer / cache)    — this file
//
// Doing less work comes first:
//   • Addresses and validations are kept across restarts in one recording index
//     shared by every playlist, so reopening a playlist only redoes what expired.
//   • Background lookups are handed out several at a time to one yt-dlp process
//     (a "group"): starting yt-dlp costs about a second and a half each time, and
//     one process also keeps YouTube's player code and connections between songs.
//   • A song you click never waits for a group: it gets its own, immediate lookup.
// Then throughput: the number of background workers adapts (see adaptive.ts),
// and never pushes past a site's limits.
//
// Where audio is kept: with "Keep songs on this PC" on (the default), songs are saved
// in the playback cache in Stash's data folder and survive restarts, so a playlist
// that was ready stays ready. Background preparation downloads each song of the
// playlist you're using after looking it up. Off, audio is only buffered while Stash
// is open. One size limit (default 2 GB); when it's full the songs used longest ago
// go first, never the song playing or ones in the playlist you're using.

export const streamSchemePrivileges = {
  scheme: STREAM_SCHEME,
  privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true }
}


const SESSION_DIR = () => join(tmpdir(), TEMP_NAME, 'playback-buffer')
const PERSIST_DIR = () => join(app.getPath('userData'), 'playback-cache')
const LEGACY_INFO_DIR = () => join(tmpdir(), TEMP_NAME, 'playback-info')
const CORS = { 'Access-Control-Allow-Origin': '*' }
const DEV = !app.isPackaged || process.env.STASH_TIMING === '1'

/** Songs per yt-dlp process for background lookups (1 = one process per song, the old way). */
const GROUP_SIZE = Math.max(1, Math.min(10, Number(process.env.STASH_PREP_BATCH ?? 5) || 5))
/** Benchmarks: a fixed number of background workers. */
const FIXED_WORKERS = Number(process.env.STASH_PREP_WORKERS ?? 0)

// ---- settings (sent by the app) --------------------------------------------------

const config = { smart: true, paused: false, keep: true, limitBytes: 2 * 1024 ** 3 }
const adaptive = new Adaptive()
if (FIXED_WORKERS > 0) adaptive.force(FIXED_WORKERS)
const MODES: PrepMode[] = ['efficiency', 'balanced', 'performance']

export function configure(c: { smart?: unknown; limitMB?: unknown; mode?: unknown; adaptive?: unknown; paused?: unknown; keep?: unknown }): void {
  if (typeof c.smart === 'boolean') config.smart = c.smart
  if (typeof c.keep === 'boolean') config.keep = c.keep
  if (typeof c.paused === 'boolean') config.paused = c.paused
  if (typeof c.limitMB === 'number' && c.limitMB >= 256 && c.limitMB <= 50_000) config.limitBytes = c.limitMB * 1024 ** 2
  if (!FIXED_WORKERS && typeof c.mode === 'string' && (MODES as string[]).includes(c.mode))
    adaptive.configure(c.mode as PrepMode, typeof c.adaptive === 'boolean' ? c.adaptive : true)
  if (!config.smart) cancelBackground(new Set())
  applyWorkers()
  pump() // e.g. un-paused: start what's waiting
  void trim()
}

// ---- what we know about each song ----------------------------------------------------

interface Lookup {
  url: string
  headers: Record<string, string>
  hls: boolean
  ext: string
  size?: number
  expires: number
  at: number
  infoFile?: string
}

interface Fill {
  ref: string
  path: string
  ext: string
  size?: number
  complete: boolean
  persistent: boolean
  lastUsed: number
  /** Settles when the fill ends (resolves on success). */
  done: Promise<void>
  failed?: StreamProblem
}

const lookups = new Map<string, Lookup>()
const buffers = new Map<string, Fill>()
const problems = new Map<string, { problem: StreamProblem; at: number }>()
let playing: string | null = null
let index: RecordingIndex | null = null
const idx = () => (index ??= new RecordingIndex(join(app.getPath('userData'), 'playback-index')))
/** The shared recording index (matches, validations, saved addresses). */
export const recordingIndex = idx

const keyOf = (ref: string) => createHash('sha1').update(ref).digest('hex').slice(0, 20)
const site = (ref: string) => ref.slice(0, 2)
const HOPELESS: StreamProblem[] = ['age', 'region', 'removed', 'private', 'premium']
const isHopeless = (p: unknown): p is StreamProblem => HOPELESS.includes(p as StreamProblem)

class StreamError extends Error {
  constructor(public problem: StreamProblem) {
    super(problem)
  }
}

// ---- status to the app (batched) -------------------------------------------------------

let pending: StreamStatus[] = []
let flushTimer: ReturnType<typeof setTimeout> | undefined
function emit(s: StreamStatus): void {
  pending.push(s)
  if (!flushTimer)
    flushTimer = setTimeout(() => {
      flushTimer = undefined
      const batch = pending
      pending = []
      for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed()) wc.send('stream:status', batch)
    }, 250)
}

// ---- measurements ------------------------------------------------------------------------

const stats = {
  requests: 0,
  cacheHits: 0,
  bufferHits: 0,
  direct: 0,
  filled: 0,
  lookups: 0,
  lookupMs: [] as number[],
  buffers: 0,
  failures: 0,
  startMs: [] as number[],
  processes: 0,
  groups: 0,
  /** Background songs finished, with when, for throughput. */
  finished: [] as number[],
  prepMs: [] as number[],
  /** Time from starting a group worker to its first answer, minus the typical gap between answers ≈ startup cost. */
  startupMs: [] as number[],
  rebuffers: 0,
  errors: [] as { at: number; song: string; problem: StreamProblem }[]
}
const push = (xs: number[], v: number, max = 500) => {
  xs.push(v)
  if (xs.length > max) xs.shift()
}
const quantile = (xs: number[], p: number) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!
}
const short = (ref: string) => keyOf(ref).slice(0, 6) // never the address or the song itself
const log = (msg: string) => DEV && console.log(`[playback] ${msg}`)
function noteError(ref: string, problem: StreamProblem): void {
  stats.errors.push({ at: Date.now(), song: short(ref), problem })
  if (stats.errors.length > 12) stats.errors.shift()
}

export function playbackStats(): PlaybackStats {
  return {
    requests: stats.requests,
    cacheHits: stats.cacheHits,
    bufferHits: stats.bufferHits,
    direct: stats.direct,
    filled: stats.filled,
    lookups: stats.lookups,
    lookupMedianMs: quantile(stats.lookupMs, 0.5),
    buffersStarted: stats.buffers,
    duplicatesAvoided: scheduler.duplicatesAvoided,
    failures: stats.failures,
    firstByteMedianMs: quantile(stats.startMs, 0.5),
    firstByteP95Ms: quantile(stats.startMs, 0.95),
    processes: stats.processes
  }
}

export function diagnostics(): PrepDiagnostics {
  const c = scheduler.counts()
  const now = Date.now()
  const recent = stats.finished.filter((t) => now - t < 5 * 60_000)
  const span = recent.length > 1 ? Math.max(now - recent[0]!, 10_000) : 0
  const ix = idx()
  return {
    mode: adaptive.currentMode,
    adaptive: adaptive.isAdaptive,
    workersAllowed: adaptive.allowed(),
    workersActive: c.workers,
    pausedForMs: Math.max(0, adaptive.pausedUntil - now),
    queued: c.queued,
    running: c.running,
    completed: scheduler.completed,
    avgPrepMs: stats.prepMs.length ? Math.round(stats.prepMs.reduce((a, b) => a + b, 0) / stats.prepMs.length) : null,
    perMinute: span ? +((recent.length / span) * 60_000).toFixed(1) : null,
    songsPerWorker: GROUP_SIZE,
    processes: stats.processes,
    groups: stats.groups,
    startupMs: quantile(stats.startupMs, 0.5),
    duplicatesAvoided: scheduler.duplicatesAvoided,
    reused: { ...ix.stats, ...ix.size() },
    cacheHitRate: stats.requests ? +((stats.cacheHits + stats.bufferHits) / stats.requests).toFixed(2) : null,
    rebuffers: stats.rebuffers,
    recentErrors: stats.errors.map((e) => ({ ago: Math.round((now - e.at) / 1000), song: e.song, problem: e.problem })),
    adjustments: adaptive.events.slice(-8).map((e) => ({ ago: Math.round((now - e.at) / 1000), workers: e.slots, why: e.why }))
  }
}

// ---- direct-streaming health (per site, time-limited) ------------------------------------

const badUntil: Record<string, number> = {}
const HEALTH_MS = 10 * 60_000
const directOk = (ref: string) => (badUntil[site(ref)] ?? 0) < Date.now()

// ---- the scheduler ------------------------------------------------------------------------

const scheduler = new Scheduler({
  background: adaptive.allowed(),
  foreground: 3,
  enabled: () => config.smart && !config.paused,
  // A clicked song whose audio is already arriving no longer needs background work held back.
  released: (key) => key.startsWith('buffer:') && !!buffers.get(key.slice(7))?.path,
  agingMs: 90_000
})
const schedule = <T,>(kind: string, ref: string, priority: PrepPriority, work: () => Promise<T>, group?: string) => scheduler.run(`${kind}:${ref}`, ref, priority, work, group)
const pump = () => scheduler.pump()
const cancelBackground = (keep: Set<string>) => void scheduler.cancelBackground(keep)

let unpauseTimer: ReturnType<typeof setTimeout> | undefined
function applyWorkers(): void {
  scheduler.setBackground(adaptive.allowed())
  clearTimeout(unpauseTimer)
  const wait = adaptive.pausedUntil - Date.now()
  if (wait > 0) unpauseTimer = setTimeout(applyWorkers, wait + 50)
}

// CPU check while background work runs (every 5 s).
let lastCpu = cpus().map((c) => c.times)
setInterval(() => {
  const now = cpus().map((c) => c.times)
  let busy = 0
  let total = 0
  now.forEach((t, i) => {
    const p = lastCpu[i] ?? t
    const d = (k: keyof typeof t) => t[k] - p[k]
    const all = d('user') + d('nice') + d('sys') + d('idle') + d('irq')
    total += all
    busy += all - d('idle')
  })
  lastCpu = now
  if (total > 0 && scheduler.counts().workers > 0) {
    adaptive.cpu(busy / total)
    applyWorkers()
  }
}, 5000).unref()

// ---- lookup -----------------------------------------------------------------------------------

const formatFor = (ref: string) =>
  ref.startsWith('yt:') ? 'bestaudio[ext=m4a]/bestaudio[acodec=opus]/bestaudio' : 'bestaudio[protocol^=http][ext=mp3]/bestaudio[protocol^=http]/bestaudio'

function cleanHeaders(v: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!v || typeof v !== 'object') return out
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (/^[A-Za-z0-9-]{1,40}$/.test(k) && typeof val === 'string' && !/[\r\n\0]/.test(val) && val.length < 1000 && !/^(cookie|host|range)$/i.test(k)) out[k] = val
  }
  return out
}

function expiryOf(url: string, ref: string): number {
  const now = Date.now()
  const m = url.match(/[?&]expire=(\d{9,11})/)
  const fromUrl = m ? Number(m[1]) * 1000 - 5 * 60_000 : 0
  // YouTube's addresses say when they expire (usually ~6 h); kept up to 5 h, 5 min short of that.
  const cap = now + (ref.startsWith('sc:') ? 20 : 300) * 60_000
  return fromUrl > now ? Math.min(fromUrl, cap) : cap
}

/** Big parts of yt-dlp's info we never need (captions, thumbnails, every other format…). */
const HEAVY = ['automatic_captions', 'subtitles', 'thumbnails', 'heatmap', 'chapters', 'description', 'tags', 'categories', 'requested_subtitles', '_format_sort_fields']
/** yt-dlp's info, trimmed to the chosen format: a few KB instead of up to a megabyte. Still loadable by yt-dlp. */
export function slimInfo(info: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(info)) if (!HEAVY.includes(k)) out[k] = v
  const chosen = new Set(String(info.format_id ?? '').split('+'))
  if (Array.isArray(info.formats)) out.formats = (info.formats as Record<string, unknown>[]).filter((f) => chosen.has(String(f?.format_id)))
  if (Array.isArray(info.requested_formats)) out.requested_formats = info.requested_formats
  return out
}

function toLookup(info: Record<string, unknown>, ref: string, expires?: number): Lookup | null {
  const url = str(info.url)
  if (!url || !/^https:\/\//.test(url)) return null
  const size = typeof info.filesize === 'number' && info.filesize > 0 ? info.filesize : undefined
  return {
    url,
    headers: cleanHeaders(info.http_headers),
    hls: /m3u8/.test(str(info.protocol) ?? ''),
    ext: (str(info.ext) ?? 'm4a').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'm4a',
    size,
    expires: expires ?? expiryOf(url, ref),
    at: Date.now()
  }
}

/** A lookup that just succeeded: remember it (memory + index) and say so. */
function accept(ref: string, info: Record<string, unknown>, startedAt: number): Lookup {
  const l = toLookup(info, ref)
  if (!l) throw new StreamError('unknown')
  const key = keyOf(ref)
  idx().saveSource(key, { expires: l.expires, info: slimInfo(info) })
  l.infoFile = idx().sourceFile(key)
  if (lookups.size > 3000) lookups.delete(lookups.keys().next().value!)
  lookups.set(ref, l)
  problems.delete(ref)
  idx().setVerdict(ref, 'ok')
  const ms = Date.now() - startedAt
  push(stats.lookupMs, ms)
  log(`lookup ${short(ref)} ${ms}ms`)
  emit({ ref, state: buffers.get(ref)?.complete ? 'cached' : 'ready' })
  return l
}

/** A lookup that failed: remember why (age-restricted and the like for days, passing trouble only briefly). */
function reject(ref: string, problem: StreamProblem, startedAt: number): StreamError {
  problems.set(ref, { problem, at: Date.now() })
  if (isHopeless(problem)) idx().setVerdict(ref, problem)
  noteError(ref, problem)
  emit({ ref, state: isHopeless(problem) ? 'unavailable' : 'temporary', problem })
  log(`lookup ${short(ref)} failed (${problem}) after ${Date.now() - startedAt}ms`)
  return new StreamError(problem)
}

/** A saved, still valid address from an earlier session. */
function restored(ref: string): Lookup | null {
  const s = idx().source(keyOf(ref))
  if (!s) return null
  const l = toLookup(s.info, ref, s.expires)
  if (!l) return null
  l.infoFile = idx().sourceFile(keyOf(ref))
  lookups.set(ref, l)
  idx().stats.sourcesReused++
  return l
}

const freshLookup = (ref: string): Lookup | null => {
  const hit = lookups.get(ref)
  if (hit && hit.expires > Date.now()) return hit
  return restored(ref)
}

const isRateLimit = (p: StreamProblem, msg = '') => p === 'bot' || /429|too many requests/i.test(msg)

/** The song's audio address (fresh), looking it up if needed. Also validates the song. */
function lookup(ref: string, priority: PrepPriority): Promise<Lookup> {
  const have = freshLookup(ref)
  if (have) return Promise.resolve(have)
  const known = problems.get(ref)
  // A song we know can't play (age-restricted, removed…) isn't looked up again for a while.
  if (known && isHopeless(known.problem) && Date.now() - known.at < 30 * 60_000) return Promise.reject(new StreamError(known.problem))
  const verdict = idx().verdict(ref)
  if (priority >= 2 && isHopeless(verdict)) {
    idx().stats.validationsReused++
    emit({ ref, state: 'unavailable', problem: verdict })
    return Promise.reject(new StreamError(verdict))
  }
  const work = async () => {
    const page = sourceUrl(ref)
    if (!page) throw new StreamError('unknown')
    emit({ ref, state: 'working' })
    const t = Date.now()
    stats.lookups++
    stats.processes++
    let info: Record<string, unknown>
    try {
      info = await ytdlpJson(['--no-playlist', '-f', formatFor(ref)], page, 45_000, undefined, true)
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      const problem = classifyStreamError(msg)
      if (priority >= 2) finishedOne(Date.now() - t, false, isRateLimit(problem, msg))
      throw reject(ref, problem, t)
    }
    if (priority >= 2) finishedOne(Date.now() - t, true)
    return accept(ref, info, t)
  }
  // A song you asked for doesn't wait for a group worker to get to it.
  if (priority <= 1 && scheduler.inBatch(`lookup:${ref}`)) {
    const grouped = schedule('lookup', ref, priority, () => Promise.reject(new Error('joined')))
    return Promise.any([schedule('lookup1', ref, priority, work), grouped]).catch((e: AggregateError) => {
      throw e.errors?.[0] ?? e
    })
  }
  return schedule('lookup', ref, priority, work, ref.startsWith('yt:') && GROUP_SIZE > 1 ? 'yt' : undefined).then(
    (l) => l,
    (e) => {
      if (priority >= 2 && !(e instanceof StreamError) && !(e instanceof Cancelled)) retryLater(ref)
      throw e
    }
  )
}

/** A background song is done (ok or not): for throughput, and for the worker count. */
function finishedOne(ms: number, ok: boolean, rateLimited = false): void {
  push(stats.finished, Date.now(), 2000)
  if (ok) push(stats.prepMs, ms)
  adaptive.record(ok, rateLimited)
  applyWorkers()
}

// Group worker: one yt-dlp process looks up several YouTube songs, one after another,
// and each answer is used as soon as it's printed.
scheduler.defineGroup('yt', {
  size: () => GROUP_SIZE,
  exec: async (all, done, signal) => {
    // Ready by now some other way (e.g. you played it): nothing to do for those.
    const refs = all.filter((r) => {
      const l = freshLookup(r)
      if (l) done(r, { ok: true, value: l })
      return !l
    })
    if (!refs.length) return
    const tools = await streamTools()
    const urls = refs.map((r) => sourceUrl(r)).filter((u): u is string => !!u)
    const byId = new Map(refs.map((r) => [r.slice(3), r]))
    const answered = new Set<string>()
    const t0 = Date.now()
    const answerTimes: number[] = []
    let last = t0
    stats.processes++
    stats.groups++
    stats.lookups += refs.length
    for (const r of refs) emit({ ref: r, state: 'working' })
    /** Marks a song answered; returns when this answer's work began (the previous answer). */
    const answer = (ref: string) => {
      answered.add(ref)
      const began = last
      last = Date.now()
      answerTimes.push(last - began)
      return began
    }
    // Stopped from outside (playlist closed), or by itself as soon as the site says to slow down.
    const stop = new AbortController()
    signal.addEventListener('abort', () => stop.abort(), { once: true })
    let limitedHere = false
    const r = await run(tools.ytdlp!, [...baseArgs(tools), '--dump-json', '--skip-download', '--no-progress', '--no-playlist', '--ignore-errors', '-f', formatFor(refs[0]!), '--', ...urls], {
      signal: stop.signal,
      timeoutMs: 45_000 * refs.length,
      maxStdout: 1,
      onStdoutLine: (line) => {
        let info: Record<string, unknown>
        try {
          info = JSON.parse(line) as Record<string, unknown>
        } catch {
          return
        }
        const ref = byId.get(String(info.id))
        if (!ref || answered.has(ref)) return
        const began = answer(ref)
        try {
          const l = accept(ref, info, began)
          finishedOne(Date.now() - began, true)
          done(ref, { ok: true, value: l })
        } catch (e) {
          done(ref, { ok: false, error: e })
        }
      },
      onStderrLine: (line) => {
        const m = line.match(/^ERROR: \[[^\]]+\] ([A-Za-z0-9_-]{11}): (.*)$/)
        const ref = m ? byId.get(m[1]!) : undefined
        if (!ref || answered.has(ref)) return
        const began = answer(ref)
        const problem = classifyStreamError(m![2]!)
        const limited = isRateLimit(problem, m![2]!)
        finishedOne(Date.now() - began, false, limited)
        done(ref, { ok: false, error: reject(ref, problem, began) })
        if (limited) {
          limitedHere = true
          retryLater(ref)
          stop.abort()
        }
      }
    })
    if (answerTimes.length > 2) {
      const gaps = answerTimes.slice(1).sort((a, b) => a - b)
      push(stats.startupMs, Math.max(0, answerTimes[0]! - gaps[Math.floor(gaps.length / 2)]!), 100)
    }
    // Songs it never got to (stopped, timed out, crashed): passing trouble, tried again later.
    for (const ref of refs)
      if (!answered.has(ref)) {
        if (signal.aborted) emit({ ref, state: lookups.has(ref) ? 'ready' : 'idle' })
        else {
          const problem: StreamProblem = limitedHere ? 'blocked' : r.timedOut ? 'network' : classifyStreamError(r.stderrTail.join('\n'))
          done(ref, { ok: false, error: reject(ref, isHopeless(problem) ? 'unknown' : problem, t0) })
          retryLater(ref)
        }
      }
  }
})

// Passing failures in the playlist you're looking at are tried again (twice at most), after a pause.
const active = { refs: new Set<string>() }
const attempts = new Map<string, number>()
let retryTimer: ReturnType<typeof setTimeout> | undefined
const retryQueue = new Set<string>()
function retryLater(ref: string): void {
  const n = attempts.get(ref) ?? 0
  if (n >= 2 || !active.refs.has(ref)) return
  attempts.set(ref, n + 1)
  retryQueue.add(ref)
  if (retryTimer) return
  retryTimer = setTimeout(
    () => {
      retryTimer = undefined
      const refs = [...retryQueue].filter((r) => active.refs.has(r))
      retryQueue.clear()
      for (const r of refs) problems.delete(r)
      prepare(refs, 5)
    },
    Math.max(30_000, adaptive.pausedUntil - Date.now() + 1000)
  )
}

// ---- buffers (session buffer / persistent cache) -------------------------------------------------

const dirFor = (_ref: string) => (config.keep ? PERSIST_DIR() : SESSION_DIR())

/** Starts (or joins) filling a song's buffer. Resolves once the file exists, so playback can begin. */
async function startBuffer(ref: string, priority: PrepPriority): Promise<Fill> {
  const have = buffers.get(ref)
  if (have && !have.failed) {
    have.lastUsed = Date.now()
    return have
  }
  return schedule('buffer', ref, priority, async () => {
    const page = sourceUrl(ref)
    if (!page) throw new StreamError('unknown')
    // Already looked up (or saved from earlier): yt-dlp reuses that. If not, one yt-dlp
    // run looks the song up and fetches it (a separate lookup first would cost another start).
    const known = problems.get(ref)
    if (known && isHopeless(known.problem) && Date.now() - known.at < 30 * 60_000) throw new StreamError(known.problem)
    const l = freshLookup(ref)
    const dir = dirFor(ref)
    await mkdir(dir, { recursive: true })
    const key = keyOf(ref)
    const tools = await streamTools()
    stats.buffers++
    const t = Date.now()
    emit({ ref, state: 'working' })

    // yt-dlp writes straight into the final name (no .part) so it can be read while it grows.
    const common = [...baseArgs(tools), '--no-playlist', '--no-progress', '--no-mtime', '--no-part', '-f', formatFor(ref), '-o', join(dir, `${key}.dl.%(ext)s`)]
    let settle!: () => void
    let fail!: (e: unknown) => void
    const done = new Promise<void>((res, rej) => {
      settle = res
      fail = rej
    })
    done.catch(() => undefined)
    const b: Fill = { ref, path: '', ext: l?.ext ?? 'm4a', size: l?.size, complete: false, persistent: dir === PERSIST_DIR(), lastUsed: Date.now(), done }

    const attempt = async (args: string[], onInfo?: (info: Record<string, unknown>) => void) => {
      stats.processes++
      return run(tools.ytdlp!, args, {
        timeoutMs: 180_000,
        maxStdout: 1,
        // The song's details, printed before the download starts (the same as a lookup).
        onStdoutLine: onInfo
          ? (line) => {
              try {
                onInfo(JSON.parse(line) as Record<string, unknown>)
              } catch {
                /* not the JSON line */
              }
            }
          : undefined
      })
    }
    const t0 = Date.now()
    const learned = (info: Record<string, unknown>) => {
      try {
        const nl = accept(ref, info, t0)
        if (!b.complete && !b.size) b.size = nl.size
        b.ext = nl.ext
      } catch {
        /* no usable address: the download still goes on */
      }
    }
    const fill = (async () => {
      // Reuse the lookup (skips several seconds); otherwise a fresh one.
      let r = l?.infoFile ? await attempt([...common, '--load-info-json', l.infoFile]) : null
      if (!r || r.code !== 0) {
        b.size = undefined // a fresh lookup may pick a different file
        if (l) lookups.delete(ref)
        stats.lookups++
        r = await attempt([...common, '--dump-json', '--no-simulate', '--', page], learned)
      }
      if (r.code !== 0) throw new StreamError(classifyStreamError(r.stderrTail.join('\n') || (r.timedOut ? 'timed out' : '')))
      const file = (await readdir(dir)).find((f) => f.startsWith(`${key}.dl.`))
      if (!file) throw new StreamError('unknown')
      const ext = extname(file).slice(1)
      const final = join(dir, `${key}.${ext}`)
      await rename(join(dir, file), final)
      b.path = final
      b.ext = ext
      b.size = (await stat(final)).size
      b.complete = true
      stats.filled++
      log(`buffer ${short(ref)} complete in ${Date.now() - t}ms (${Math.round(b.size / 1024)} KB)`)
      emit({ ref, state: 'cached' })
      void trim()
    })()
    fill.then(settle, (e) => {
      b.failed = e instanceof StreamError ? e.problem : 'unknown'
      buffers.delete(ref)
      if (isHopeless(b.failed)) {
        problems.set(ref, { problem: b.failed, at: Date.now() })
        idx().setVerdict(ref, b.failed)
      }
      emit({ ref, state: isHopeless(b.failed) ? 'unavailable' : 'temporary', problem: b.failed })
      fail(e)
    })
    buffers.set(ref, b)

    // Wait for the first bytes (or the end, whichever comes first).
    const deadline = Date.now() + 120_000
    while (!b.complete && !b.failed && Date.now() < deadline) {
      const file = (await readdir(dir).catch(() => [] as string[])).find((f) => f.startsWith(`${key}.dl.`))
      if (file) {
        const p = join(dir, file)
        const size = await stat(p)
          .then((s) => s.size)
          .catch(() => 0)
        if (size > 64 * 1024) {
          b.path = p
          b.ext = extname(file).slice(1)
          pump()
          break
        }
      }
      await new Promise((r) => setTimeout(r, 60))
    }
    if (b.failed) throw new StreamError(b.failed)
    if (!b.path) throw new StreamError('network')
    // The job counts as running until the fill ends, so background slots stay honest.
    await done.catch(() => undefined)
    return b
  }).then(
    (b) => b,
    (e) => {
      // The scheduler waits for the whole fill; a caller that needs to play waits only for the start.
      throw e
    }
  )
}

/** Like startBuffer, but returns as soon as playback can begin (doesn't wait for the whole song). */
async function bufferReady(ref: string, priority: PrepPriority): Promise<Fill> {
  const job = startBuffer(ref, priority)
  const t = Date.now()
  while (Date.now() - t < 120_000) {
    const b = buffers.get(ref)
    if (b?.complete || (b && b.path)) return b
    if (b?.failed) throw new StreamError(b.failed)
    const settled = await Promise.race([job.then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), 60))])
    if (settled) return job
  }
  throw new StreamError('network')
}

/** Songs in the playlist you're using: kept when the cache is full (others go first). */
const protectedRefs = () => active.refs

async function trim(): Promise<void> {
  // Everything on disk: songs in use this session, and saved ones not asked for yet.
  type Entry = { size: number; lastUsed: number; ref?: string; key: string; path: string }
  const entries: Entry[] = [
    ...[...buffers.values()].filter((b) => b.complete).map((b) => ({ size: b.size ?? 0, lastUsed: b.lastUsed, ref: b.ref, key: keyOf(b.ref), path: b.path })),
    ...[...persistentFiles.entries()].map(([key, f]) => ({ size: f.size, lastUsed: f.mtime, key, path: f.path }))
  ]
  let total = entries.reduce((a, e) => a + e.size, 0)
  const keep = protectedRefs()
  // Longest unused first; songs of the playlist you're using only if nothing else is left.
  entries.sort((x, y) => Number(!!x.ref && keep.has(x.ref)) - Number(!!y.ref && keep.has(y.ref)) || x.lastUsed - y.lastUsed)
  for (const e of entries) {
    if (total <= config.limitBytes) break
    if (e.ref === playing) continue // never the song that's playing
    if (e.ref) buffers.delete(e.ref)
    else persistentFiles.delete(e.key)
    total -= e.size
    await rm(e.path, { force: true }).catch(() => undefined)
    if (e.ref) emit({ ref: e.ref, state: (lookups.get(e.ref)?.expires ?? 0) > Date.now() ? 'ready' : 'idle' })
  }
}

function cachedBytes(): number {
  let n = 0
  for (const b of buffers.values()) if (b.complete) n += b.size ?? 0
  for (const f of persistentFiles.values()) n += f.size
  return n
}

/** Room for another song without pushing out one from the playlist you're using? */
function roomForMore(): boolean {
  const keep = protectedRefs()
  let used = 0
  for (const b of buffers.values()) if (b.complete && keep.has(b.ref)) used += b.size ?? 0
  return used + 8 * 1024 ** 2 < config.limitBytes
}

export function cacheUsage(): { bytes: number; songs: number; limitBytes: number; persistentSongs: number } {
  const done = [...buffers.values()].filter((b) => b.complete)
  return {
    bytes: cachedBytes(),
    songs: done.length + persistentFiles.size,
    limitBytes: config.limitBytes,
    persistentSongs: done.filter((b) => b.persistent).length + persistentFiles.size
  }
}

export async function clearCache(): Promise<void> {
  for (const b of [...buffers.values()]) {
    if (b.ref === playing || !b.complete) continue
    buffers.delete(b.ref)
    await rm(b.path, { force: true }).catch(() => undefined)
    emit({ ref: b.ref, state: lookups.get(b.ref) ? 'ready' : 'idle' })
  }
  for (const [key, f] of [...persistentFiles.entries()]) {
    persistentFiles.delete(key)
    await rm(f.path, { force: true }).catch(() => undefined)
  }
}

/** On start: load the recording index; drop leftovers of interrupted fills; re-register complete persistent files. */
async function restore(): Promise<void> {
  idx().load()
  try {
    rmSync(SESSION_DIR(), { recursive: true, force: true })
    rmSync(LEGACY_INFO_DIR(), { recursive: true, force: true })
  } catch {
    /* in use */
  }
  try {
    for (const f of await readdir(PERSIST_DIR())) {
      const p = join(PERSIST_DIR(), f)
      if (f.includes('.dl.')) {
        await rm(p, { force: true })
        continue
      }
      // Persistent entries are matched to songs when the app asks for them (by key), see below.
      const s = await stat(p)
      if (s.size < 16 * 1024) await rm(p, { force: true }) // too small to be real audio
      else persistentFiles.set(f.split('.')[0]!, { path: p, size: s.size, ext: extname(f).slice(1), mtime: s.mtimeMs })
    }
  } catch {
    /* no cache yet */
  }
  void trim() // the limit may have been lowered since
}
/** Saved songs from earlier sessions (by key), picked up as the app asks for them. */
const persistentFiles = new Map<string, { path: string; size: number; ext: string; mtime: number }>()

/** On quit: stop workers, save the index, empty the session buffer (synchronous so it finishes before exit). */
export function clearSessionBuffer(): void {
  config.smart = false
  scheduler.stopAll()
  idx().flush()
  try {
    rmSync(SESSION_DIR(), { recursive: true, force: true })
    rmSync(LEGACY_INFO_DIR(), { recursive: true, force: true })
  } catch {
    /* in use */
  }
}

/** A song saved in an earlier session: in use again (counts as cached). */
function adoptPersistent(ref: string): Fill | undefined {
  const f = persistentFiles.get(keyOf(ref))
  if (!f) return undefined
  const b: Fill = { ref, path: f.path, ext: f.ext, size: f.size, complete: true, persistent: true, lastUsed: Date.now(), done: Promise.resolve() }
  buffers.set(ref, b)
  persistentFiles.delete(keyOf(ref))
  return b
}

// ---- serving audio -------------------------------------------------------------------------------

const TYPES: Record<string, string> = { m4a: 'audio/mp4', mp4: 'audio/mp4', webm: 'audio/webm', opus: 'audio/ogg', ogg: 'audio/ogg', mp3: 'audio/mpeg', aac: 'audio/aac' }
const typeOf = (ext: string) => TYPES[ext.toLowerCase()] ?? 'audio/mpeg'

function parseRange(range: string | null, size: number): { start: number; end: number } | null {
  const m = range?.match(/^bytes=(\d*)-(\d*)$/)
  if (!m || (!m[1] && !m[2])) return null
  let start = m[1] ? Number(m[1]) : size - Number(m[2])
  let end = m[1] && m[2] ? Number(m[2]) : size - 1
  start = Math.max(0, start)
  end = Math.min(size - 1, end)
  return start <= end ? { start, end } : null
}

/** A finished file, with ranges (seeking). */
async function fileResponse(path: string, ext: string, range: string | null): Promise<Response> {
  const size = (await stat(path)).size
  const r = parseRange(range, size)
  const type = typeOf(ext)
  if (r)
    return new Response(Readable.toWeb(createReadStream(path, r)) as ReadableStream, {
      status: 206,
      headers: { ...CORS, 'Content-Type': type, 'Content-Length': String(r.end - r.start + 1), 'Content-Range': `bytes ${r.start}-${r.end}/${size}`, 'Accept-Ranges': 'bytes' }
    })
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers: { ...CORS, 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } })
}

/**
 * A file that's still arriving: bytes are sent as they land. When the final size
 * is known (from the lookup), ranges work too, so seeking waits for the data
 * instead of failing.
 */
function growingResponse(b: Fill, range: string | null): Response {
  const size = b.size
  const r = size ? parseRange(range, size) : null
  let pos = r?.start ?? 0
  const end = r?.end ?? (size ? size - 1 : Infinity)
  let fh: Awaited<ReturnType<typeof open>> | null = null
  const body = new ReadableStream<Uint8Array>({
    async pull(ctl) {
      try {
        for (;;) {
          if (pos > end) {
            ctl.close()
            await fh?.close()
            return
          }
          // One handle for the whole song: it stays valid when the finished file is renamed.
          if (!fh) fh = await open(b.path, 'r')
          const want = Math.min(256 * 1024, end - pos + 1)
          const buf = Buffer.alloc(Number.isFinite(want) ? want : 256 * 1024)
          const { bytesRead } = await fh.read(buf, 0, buf.length, pos)
          if (bytesRead > 0) {
            pos += bytesRead
            ctl.enqueue(new Uint8Array(buf.subarray(0, bytesRead)))
            return
          }
          if (b.complete) {
            ctl.close()
            await fh.close()
            return
          }
          if (b.failed) throw new Error('fill failed')
          await new Promise((res) => setTimeout(res, 70))
        }
      } catch (e) {
        await fh?.close().catch(() => undefined)
        ctl.error(e)
      }
    },
    async cancel() {
      await fh?.close().catch(() => undefined)
    }
  })
  const headers: Record<string, string> = { ...CORS, 'Content-Type': typeOf(b.ext) }
  if (size) {
    headers['Accept-Ranges'] = 'bytes'
    headers['Content-Length'] = String(end - (r?.start ?? 0) + 1)
    if (r) headers['Content-Range'] = `bytes ${r.start}-${end}/${size}`
  }
  return new Response(body, { status: r ? 206 : 200, headers })
}

/** The site's answer, or an error if it hasn't started answering within a few seconds. */
async function upstream(l: Lookup, range: string | null): Promise<Response> {
  const headers: Record<string, string> = { ...l.headers }
  if (range && /^bytes=\d*-\d*$/.test(range)) headers.Range = range
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 4000)
  try {
    return await net.fetch(l.url, { headers, signal: ctl.signal })
  } finally {
    clearTimeout(timer)
  }
}

const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges']

async function serve(ref: string, range: string | null): Promise<{ res: Response; path: string }> {
  const b = buffers.get(ref) ?? adoptPersistent(ref)
  // 1. Already here: play from disk.
  if (b?.complete) {
    b.lastUsed = Date.now()
    stats.cacheHits++
    return { res: await fileResponse(b.path, b.ext, range), path: 'cache' }
  }
  // 2. Arriving now: play while it lands.
  if (b && b.path && !b.failed) {
    b.lastUsed = Date.now()
    stats.bufferHits++
    return { res: growingResponse(b, range), path: 'buffer' }
  }
  // 3. Direct from the site (when that's been working).
  if (directOk(ref)) {
    let l: Lookup | null = null
    try {
      l = await lookup(ref, 0)
    } catch (e) {
      if (e instanceof StreamError && HOPELESS.includes(e.problem)) throw e
    }
    if (l && !l.hls) {
      const r = await upstream(l, range).catch(() => null)
      if (r && (r.ok || r.status === 206)) {
        const headers: Record<string, string> = { ...CORS }
        for (const k of PASS) {
          const v = r.headers.get(k)
          if (v) headers[k] = v
        }
        if (!/^(audio|video)\//.test(headers['content-type'] ?? '')) headers['content-type'] = typeOf(l.ext)
        stats.direct++
        return { res: new Response(r.body, { status: r.status, headers }), path: 'direct' }
      }
      // Refused, expired or no answer: no waiting around. The buffer takes over at once;
      // direct streaming rests for this site for a while (not forever).
      if (r && (r.status === 403 || r.status === 410) && Date.now() - l.at > 10 * 60_000) lookups.delete(ref)
      else badUntil[site(ref)] = Date.now() + HEALTH_MS
    }
  }
  // 4. Fill it (reusing the lookup) and play as soon as the first bytes land.
  const nb = await bufferReady(ref, 0)
  return { res: nb.complete ? await fileResponse(nb.path, nb.ext, range) : growingResponse(nb, range), path: 'fill' }
}


/** Must run after `app.whenReady()`. */
export function handleStreamScheme(): void {
  void restore()
  protocol.handle(STREAM_SCHEME, async (req) => {
    let ref: string
    try {
      ref = decodeURIComponent(new URL(req.url).pathname.replace(/^\//, ''))
    } catch {
      return new Response(null, { status: 400 })
    }
    if (!isStreamRef(ref)) return new Response(null, { status: 404 })
    const t = Date.now()
    stats.requests++
    const first = !req.headers.get('range') || /^bytes=0-/.test(req.headers.get('range') ?? '')
    if (first && playing !== ref) idx().played(ref)
    playing = ref
    if (process.env.STASH_TRACE) console.log(`[playback] request ${short(ref)} range=${req.headers.get('range') ?? 'none'}`)
    try {
      const { res, path } = await serve(ref, req.headers.get('range'))
      problems.delete(ref)
      if (first) {
        push(stats.startMs, Date.now() - t)
        log(`play ${short(ref)} via ${path}: answered in ${Date.now() - t}ms`)
      }
      return res
    } catch (e) {
      const problem = e instanceof StreamError ? e.problem : 'unknown'
      problems.set(ref, { problem, at: Date.now() })
      if (isHopeless(problem)) idx().setVerdict(ref, problem)
      stats.failures++
      noteError(ref, problem)
      log(`play ${short(ref)} failed (${problem}) after ${Date.now() - t}ms`)
      emit({ ref, state: isHopeless(problem) ? 'unavailable' : 'temporary', problem })
      return new Response(null, { status: 502 })
    }
  })
}

// ---- requests from the app --------------------------------------------------------------------

/** Why the last attempt to play this song failed, if it did. */
export function streamProblem(ref: string): StreamProblem | null {
  return problems.get(ref)?.problem ?? null
}

/**
 * Prepares songs at a priority. P0–P1 also fill the buffer (the very next song
 * starts at once); P2–P6 look the song up (which validates it too). Songs that
 * are already looked up, or known not to play, cost nothing.
 */
export function prepare(refs: string[], priority: PrepPriority): void {
  for (const ref of refs.slice(0, 5000)) {
    if (!isStreamRef(ref)) continue
    // Saved on this PC (this session or an earlier one): nothing to do.
    if ((buffers.get(ref) ?? adoptPersistent(ref))?.complete) {
      emit({ ref, state: 'cached' })
      continue
    }
    if (priority <= 1) void startBuffer(ref, priority).catch(() => undefined)
    else if ((lookups.get(ref)?.expires ?? 0) > Date.now()) keepSong(ref, priority) // looked up: save the audio too
    else if ((scheduler.priorityOf(`lookup:${ref}`) ?? 99) <= priority) continue // already on its way, as soon or sooner
    else if (restored(ref)) {
      emit({ ref, state: 'ready' })
      keepSong(ref, priority)
    } else
      void lookup(ref, priority)
        .then(() => keepSong(ref, priority))
        .catch(() => undefined)
  }
}

/**
 * "Keep songs on this PC": after a song of the playlist you're using is looked up,
 * its audio is saved too (after everything else waiting, so the whole playlist gets
 * looked up first). Not for other playlists (P6), and not past the cache size.
 */
function keepSong(ref: string, priority: PrepPriority): void {
  if (!config.keep || priority < 2 || priority > 5 || !active.refs.has(ref)) return
  if (buffers.has(ref) || scheduler.has(`buffer:${ref}`) || !roomForMore()) return
  void startBuffer(ref, 5).catch(() => undefined)
}

/**
 * The playlist you're looking at, and (optionally) the one you used before it.
 *   active playlist   songs you've played recently first (P4), the rest in order (P5)
 *   other playlist    only songs never checked, validated at the lowest priority (P6);
 *                     their audio addresses would expire before you got to them, so
 *                     nothing more is done ahead of time
 * Queued work for anything else is dropped.
 */
export function setActive(refs: string[], others: string[] = []): void {
  const list = [...new Set(refs.filter(isStreamRef))]
  const rest = [...new Set(others.filter(isStreamRef))].filter((r) => !list.includes(r))
  active.refs = new Set(list)
  cancelBackground(new Set([...list, ...rest]))
  const ix = idx()
  const recent = list
    .filter((r) => ix.rec(r)?.lp)
    .sort((a, b) => (ix.rec(b)!.lp ?? 0) - (ix.rec(a)!.lp ?? 0))
    .slice(0, 40)
  const recentSet = new Set(recent)
  prepare(recent, 4)
  prepare(
    list.filter((r) => !recentSet.has(r)),
    5
  )
  const unchecked = rest.filter((r) => !ix.verdict(r)).slice(0, 500)
  for (const r of rest) if (ix.verdict(r)) idx().stats.validationsReused++
  prepare(unchecked, 6)
}

/** Current readiness of some songs (for the indicator when a playlist opens). */
export function readiness(refs: string[]): StreamStatus[] {
  const ix = idx()
  return refs.filter(isStreamRef).map((ref) => {
    const b = buffers.get(ref) ?? adoptPersistent(ref)
    const p = problems.get(ref)
    if (b?.complete) return { ref, state: 'cached' }
    if (p) return { ref, state: isHopeless(p.problem) ? 'unavailable' : 'temporary', problem: p.problem }
    if ((lookups.get(ref)?.expires ?? 0) > Date.now() || ix.hasSource(keyOf(ref))) return { ref, state: 'ready' }
    if (scheduler.has(`lookup:${ref}`) || scheduler.has(`lookup1:${ref}`) || scheduler.has(`buffer:${ref}`)) return { ref, state: 'working' }
    const v = ix.verdict(ref)
    if (v === 'ok') return { ref, state: 'checked' }
    if (isHopeless(v)) return { ref, state: 'unavailable', problem: v }
    return { ref, state: 'idle' }
  })
}

/**
 * The site asked Stash to slow down (429, "confirm you're not a bot"): matching and
 * preparation share one pause (1 min, doubling up to 10 while it keeps happening).
 */
export function noteRateLimit(): void {
  adaptive.record(false, true)
  applyWorkers()
}

/** Until when everything that asks YouTube for something should wait (0 = no pause). */
export function rateLimitedUntil(): number {
  return adaptive.pausedUntil > Date.now() ? adaptive.pausedUntil : 0
}

/** "Check again": forget what's known about these songs and look them up now. */
export function recheck(refs: string[]): void {
  for (const ref of refs.filter(isStreamRef).slice(0, 50)) {
    problems.delete(ref)
    lookups.delete(ref)
    idx().clearVerdict(ref)
    idx().dropSource(keyOf(ref))
    void lookup(ref, 2).catch(() => undefined)
  }
}

/** Playback stalled while songs were being prepared: background work backs off. */
export function reportRebuffer(): void {
  stats.rebuffers++
  if (scheduler.counts().workers > 0) {
    adaptive.rebuffer()
    applyWorkers()
  }
}
