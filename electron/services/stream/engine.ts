import { app, net, protocol, webContents } from 'electron'
import { createHash } from 'node:crypto'
import { createReadStream, rmSync } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { STREAM_SCHEME, classifyStreamError, isStreamRef, sourceUrl, type StreamProblem } from '../../../shared/stream'
import type { PlaybackStats, PrepPriority, StreamStatus } from '../../../shared/types/playback'
import { TEMP_NAME } from '../../lib/paths'
import { run } from '../runner/runner'
import { baseArgs } from '../extractor/extractor'
import { streamTools, str, ytdlpJson } from './ytdlp'
import { Scheduler } from './scheduler'

// The Playlist Preparation Engine: everything needed to play a streamed song
// (YouTube, SoundCloud), moved away from the moment you press play.
//
//   lookup  yt-dlp finds the song's audio address and checks it plays (the
//           "validation"). Kept in memory until the address expires.
//   buffer  yt-dlp fetches the audio into a playback buffer. Playback can start
//           while it's still arriving (the file is read as it grows).
//
// One scheduler runs all of it, by priority (P0 = the song you clicked … P5 =
// idle validation). The same work is never done twice at once: a second request
// joins the first and can raise its priority. Background work is limited to two
// jobs so the song you pick is never stuck behind it.
//
// Where audio may be kept: providers whose terms restrict caching (YouTube,
// SoundCloud) only get a session buffer, emptied when Stash closes. A provider
// marked "persistent" would be kept across restarts in the Smart Playback Cache.
// Both share one size limit (default 2 GB) and are evicted oldest-first, never
// the song that's playing.

export const streamSchemePrivileges = {
  scheme: STREAM_SCHEME,
  privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true }
}

/** May a provider's audio be kept after Stash closes? (Their terms decide.) */
const CACHE_POLICY: Record<string, 'session' | 'persistent'> = { yt: 'session', sc: 'session' }

const SESSION_DIR = () => join(tmpdir(), TEMP_NAME, 'playback-buffer')
const PERSIST_DIR = () => join(app.getPath('userData'), 'playback-cache')
const INFO_DIR = () => join(tmpdir(), TEMP_NAME, 'playback-info')
const CORS = { 'Access-Control-Allow-Origin': '*' }
const DEV = !app.isPackaged || process.env.STASH_TIMING === '1'

// ---- settings (sent by the app) --------------------------------------------------

const config = { smart: true, limitBytes: 2 * 1024 ** 3 }
export function configure(c: { smart?: unknown; limitMB?: unknown }): void {
  if (typeof c.smart === 'boolean') config.smart = c.smart
  if (typeof c.limitMB === 'number' && c.limitMB >= 256 && c.limitMB <= 50_000) config.limitBytes = c.limitMB * 1024 ** 2
  if (!config.smart) cancelBackground(new Set())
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

const keyOf = (ref: string) => createHash('sha1').update(ref).digest('hex').slice(0, 20)
const site = (ref: string) => ref.slice(0, 2)
const HOPELESS: StreamProblem[] = ['age', 'region', 'removed', 'private', 'premium']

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

// ---- measurements (development) ---------------------------------------------------------

const stats = { requests: 0, cacheHits: 0, bufferHits: 0, direct: 0, filled: 0, lookups: 0, lookupMs: [] as number[], buffers: 0, dedup: 0, failures: 0, startMs: [] as number[], processes: 0 }
const quantile = (xs: number[], p: number) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!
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
const short = (ref: string) => keyOf(ref).slice(0, 6) // never the address or the song itself
const log = (msg: string) => DEV && console.log(`[playback] ${msg}`)

// ---- direct-streaming health (per site, time-limited) ------------------------------------

const badUntil: Record<string, number> = {}
const HEALTH_MS = 10 * 60_000
const directOk = (ref: string) => (badUntil[site(ref)] ?? 0) < Date.now()

// ---- the scheduler ------------------------------------------------------------------------

const scheduler = new Scheduler({
  background: 2,
  foreground: 3,
  enabled: () => config.smart,
  // A clicked song whose audio is already arriving no longer needs background work held back.
  released: (key) => key.startsWith('buffer:') && !!buffers.get(key.slice(7))?.path
})
const schedule = <T,>(kind: 'lookup' | 'buffer', ref: string, priority: PrepPriority, work: () => Promise<T>) => scheduler.run(`${kind}:${ref}`, ref, priority, work)
const pump = () => scheduler.pump()
const cancelBackground = (keep: Set<string>) => void scheduler.cancelBackground(keep)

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
  const cap = now + (ref.startsWith('sc:') ? 20 : 120) * 60_000
  return fromUrl > now ? Math.min(fromUrl, cap) : cap
}

/** The song's audio address (fresh), looking it up if needed. Also validates the song. */
function lookup(ref: string, priority: PrepPriority): Promise<Lookup> {
  const hit = lookups.get(ref)
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit)
  const known = problems.get(ref)
  // A song we know can't play (age-restricted, removed…) isn't looked up again for a while.
  if (known && HOPELESS.includes(known.problem) && Date.now() - known.at < 30 * 60_000) return Promise.reject(new StreamError(known.problem))
  return schedule('lookup', ref, priority, async () => {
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
      const problem = classifyStreamError(e instanceof Error ? e.message : '')
      problems.set(ref, { problem, at: Date.now() })
      emit({ ref, state: HOPELESS.includes(problem) ? 'unavailable' : 'temporary', problem })
      log(`lookup ${short(ref)} failed (${problem}) after ${Date.now() - t}ms`)
      throw new StreamError(problem)
    }
    const url = str(info.url)
    if (!url || !/^https:\/\//.test(url)) throw new StreamError('unknown')
    const size = typeof info.filesize === 'number' && info.filesize > 0 ? info.filesize : undefined
    const l: Lookup = {
      url,
      headers: cleanHeaders(info.http_headers),
      hls: /m3u8/.test(str(info.protocol) ?? ''),
      ext: (str(info.ext) ?? 'm4a').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'm4a',
      size,
      expires: expiryOf(url, ref),
      at: Date.now()
    }
    try {
      await mkdir(INFO_DIR(), { recursive: true })
      l.infoFile = join(INFO_DIR(), `${keyOf(ref)}.json`)
      await writeFile(l.infoFile, JSON.stringify(info), 'utf8')
    } catch {
      l.infoFile = undefined
    }
    if (lookups.size > 2000) lookups.delete(lookups.keys().next().value!)
    lookups.set(ref, l)
    problems.delete(ref)
    const ms = Date.now() - t
    stats.lookupMs.push(ms)
    log(`lookup ${short(ref)} ${ms}ms`)
    emit({ ref, state: buffers.get(ref)?.complete ? 'cached' : 'ready' })
    return l
  })
}

// ---- buffers (session buffer / persistent cache) -------------------------------------------------

const dirFor = (ref: string) => (CACHE_POLICY[site(ref)] === 'persistent' ? PERSIST_DIR() : SESSION_DIR())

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
    const l = await lookup(ref, priority).catch((e: unknown) => {
      if (e instanceof StreamError && HOPELESS.includes(e.problem)) throw e
      return null
    })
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

    const attempt = async (args: string[]) => {
      stats.processes++
      return run(tools.ytdlp!, args, { timeoutMs: 180_000 })
    }
    const fill = (async () => {
      // Reuse the lookup (skips several seconds); otherwise a fresh one.
      let r = l?.infoFile ? await attempt([...common, '--load-info-json', l.infoFile]) : null
      if (!r || r.code !== 0) {
        b.size = undefined // a fresh lookup may pick a different file
        r = await attempt([...common, '--', page])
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
      emit({ ref, state: HOPELESS.includes(b.failed) ? 'unavailable' : 'temporary', problem: b.failed })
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

async function trim(): Promise<void> {
  const all = [...buffers.values()].filter((b) => b.complete)
  let total = all.reduce((a, b) => a + (b.size ?? 0), 0)
  for (const b of all.sort((x, y) => x.lastUsed - y.lastUsed)) {
    if (total <= config.limitBytes) break
    if (b.ref === playing) continue // never the song that's playing
    buffers.delete(b.ref)
    total -= b.size ?? 0
    await rm(b.path, { force: true }).catch(() => undefined)
  }
}

export function cacheUsage(): { bytes: number; songs: number; limitBytes: number; persistentSongs: number } {
  const done = [...buffers.values()].filter((b) => b.complete)
  return { bytes: done.reduce((a, b) => a + (b.size ?? 0), 0), songs: done.length, limitBytes: config.limitBytes, persistentSongs: done.filter((b) => b.persistent).length }
}

export async function clearCache(): Promise<void> {
  for (const b of [...buffers.values()]) {
    if (b.ref === playing || !b.complete) continue
    buffers.delete(b.ref)
    await rm(b.path, { force: true }).catch(() => undefined)
    emit({ ref: b.ref, state: lookups.get(b.ref) ? 'ready' : 'idle' })
  }
}

/** On start: drop leftovers of interrupted fills; re-register complete persistent files. */
async function restore(): Promise<void> {
  try {
    rmSync(SESSION_DIR(), { recursive: true, force: true })
    rmSync(INFO_DIR(), { recursive: true, force: true })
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
      else persistentFiles.set(f.split('.')[0]!, { path: p, size: s.size, ext: extname(f).slice(1) })
    }
  } catch {
    /* no cache yet */
  }
}
const persistentFiles = new Map<string, { path: string; size: number; ext: string }>()

/** Empties the session buffer (on quit; synchronous so it finishes before exit). */
export function clearSessionBuffer(): void {
  try {
    rmSync(SESSION_DIR(), { recursive: true, force: true })
    rmSync(INFO_DIR(), { recursive: true, force: true })
  } catch {
    /* in use */
  }
}

function adoptPersistent(ref: string): Fill | undefined {
  const f = persistentFiles.get(keyOf(ref))
  if (!f || CACHE_POLICY[site(ref)] !== 'persistent') return undefined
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
    playing = ref
    if (process.env.STASH_TRACE) console.log(`[playback] request ${short(ref)} range=${req.headers.get('range') ?? 'none'}`)
    try {
      const { res, path } = await serve(ref, req.headers.get('range'))
      problems.delete(ref)
      if (!req.headers.get('range') || /^bytes=0-/.test(req.headers.get('range') ?? '')) {
        stats.startMs.push(Date.now() - t)
        log(`play ${short(ref)} via ${path}: answered in ${Date.now() - t}ms`)
      }
      return res
    } catch (e) {
      const problem = e instanceof StreamError ? e.problem : 'unknown'
      problems.set(ref, { problem, at: Date.now() })
      stats.failures++
      log(`play ${short(ref)} failed (${problem}) after ${Date.now() - t}ms`)
      emit({ ref, state: HOPELESS.includes(problem) ? 'unavailable' : 'temporary', problem })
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
 * starts at once); P2–P5 look the song up and validate it.
 */
export function prepare(refs: string[], priority: PrepPriority): void {
  for (const ref of refs.slice(0, 2000)) {
    if (!isStreamRef(ref)) continue
    if (buffers.get(ref)?.complete) {
      emit({ ref, state: 'cached' })
      continue
    }
    if (priority <= 1) void startBuffer(ref, priority).catch(() => undefined)
    else void lookup(ref, priority).catch(() => undefined)
  }
}

/** The playlist on screen: prepare it (P4) and drop queued background work for anything else. */
export function setActive(refs: string[]): void {
  const keep = new Set(refs.filter(isStreamRef))
  cancelBackground(keep)
  prepare([...keep], 4)
}

/** Current readiness of some songs (for the indicator when a playlist opens). */
export function readiness(refs: string[]): StreamStatus[] {
  return refs.filter(isStreamRef).map((ref) => {
    const b = buffers.get(ref)
    const p = problems.get(ref)
    if (b?.complete) return { ref, state: 'cached' }
    if (p) return { ref, state: HOPELESS.includes(p.problem) ? 'unavailable' : 'temporary', problem: p.problem }
    if ((lookups.get(ref)?.expires ?? 0) > Date.now()) return { ref, state: 'ready' }
    if (scheduler.has(`lookup:${ref}`) || scheduler.has(`buffer:${ref}`)) return { ref, state: 'working' }
    return { ref, state: 'idle' }
  })
}
