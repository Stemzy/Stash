#!/usr/bin/env node
// Real-world preparation benchmark: how fast can songs of a YouTube playlist be looked up
// (the "ready" step of imported playlists), one yt-dlp process per song (Stash before)
// versus several songs per process with 2, 4 and 6 workers (Stash now)?
//
//   npm run bench:prep -- --playlist "https://www.youtube.com/playlist?list=…" [--songs 30] [--workers 2,4,6]
//
// Uses the same yt-dlp (and Deno) as Stash in development, with the same options.
// Every configuration gets different songs, so nothing is answered from yt-dlp's
// own cache. It's gentle: one configuration at a time, a pause in between, and it
// stops at once if YouTube says to slow down (429 / "confirm you're not a bot").
// Nothing is downloaded and no song names are printed, only counts and times.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def
}
const PLAYLIST = arg('playlist')
const SONGS = Math.max(5, Math.min(100, Number(arg('songs', 30))))
const WORKERS = String(arg('workers', '2,4,6')).split(',').map(Number).filter((n) => n >= 1 && n <= 8)
const GROUP = Math.max(2, Math.min(10, Number(arg('group', 5))))
const PAUSE_MS = 20_000

if (!PLAYLIST || !/^https:\/\/(www\.|music\.)?youtube\.com\/(playlist\?list=|watch\?)/.test(PLAYLIST)) {
  console.log('Usage: npm run bench:prep -- --playlist "https://www.youtube.com/playlist?list=…" [--songs 30] [--workers 2,4,6]')
  process.exit(1)
}

// ---- tools (same places Stash looks) ----
const exe = process.platform === 'win32' ? '.exe' : ''
const target = `${process.platform}-${process.arch}`
function newest(dir, file) {
  if (!existsSync(dir)) return undefined
  const vs = readdirSync(dir).sort().reverse()
  for (const v of vs) if (existsSync(join(dir, v, file))) return join(dir, v, file)
  return undefined
}
const appData = process.env.APPDATA ?? join(homedir(), '.config')
const toolDirs = ['Stash', 'stash', 'downloader'].map((n) => join(appData, n, 'tools', target))
const find = (tool, file) => arg(tool) ?? toolDirs.map((d) => newest(join(d, tool), file)).find(Boolean) ?? [join(repo, 'resources', 'bin', target, file)].find(existsSync)
const YTDLP = find('ytdlp', `yt-dlp${exe}`)
const DENO = find('deno', `deno${exe}`)
if (!YTDLP) {
  console.log('Couldn’t find yt-dlp. Run "npm run fetch-binaries" first, or pass --ytdlp <path>.')
  process.exit(1)
}
const base = ['--ignore-config', '--no-warnings', '--socket-timeout', '20', ...(DENO ? ['--js-runtimes', `deno:${DENO}`] : [])]
const FORMAT = 'bestaudio[ext=m4a]/bestaudio[acodec=opus]/bestaudio'

/** Runs yt-dlp (argument array, never a shell). Calls onLine for each stdout/stderr line. */
function ytdlp(args, onOut, onErr) {
  return new Promise((resolve) => {
    const child = spawn(YTDLP, [...base, ...args], { shell: false, windowsHide: true })
    let out = ''
    let err = ''
    const lines = (buf, chunk, fn) => {
      buf += chunk
      const parts = buf.split(/\r?\n/)
      for (const l of parts.slice(0, -1)) if (l) fn?.(l)
      return parts.at(-1)
    }
    child.stdout.setEncoding('utf8').on('data', (c) => (out = lines(out, c, onOut)))
    child.stderr.setEncoding('utf8').on('data', (c) => (err = lines(err, c, onErr)))
    child.on('close', (code) => resolve(code))
    child.on('error', () => resolve(-1))
  })
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : null
}
const limited = (line) => /429|too many requests|not a bot/i.test(line)
const kind = (line) =>
  limited(line) ? 'rate limit' : /age|inappropriate/i.test(line) ? 'age' : /country/i.test(line) ? 'region' : /private/i.test(line) ? 'private' : /unavailable|removed/i.test(line) ? 'unavailable' : 'other'

// ---- 1. process start-up ----
console.log(`yt-dlp: ${YTDLP}${DENO ? `\nDeno:   ${DENO}` : '\nDeno:   not found (YouTube lookups may be slower or fail)'}`)
const starts = []
for (let i = 0; i < 3; i++) {
  const t = Date.now()
  await ytdlp(['--version'])
  starts.push(Date.now() - t)
}
console.log(`Starting yt-dlp: ${median(starts)} ms (median of 3)\n`)

// ---- 2. the songs ----
const configs = [{ label: 'One process per song, 2 at a time (Stash before)', workers: 2, group: 1 }, ...WORKERS.map((w) => ({ label: `${GROUP} songs per process, ${w} workers`, workers: w, group: GROUP }))]
let ids = []
await ytdlp(['--flat-playlist', '--dump-single-json', '--playlist-end', String(SONGS * configs.length), '--', PLAYLIST], (l) => {
  try {
    const j = JSON.parse(l)
    ids = (j.entries ?? []).map((e) => e?.id).filter((id) => /^[A-Za-z0-9_-]{11}$/.test(id ?? ''))
  } catch {
    /* not JSON */
  }
})
if (ids.length < SONGS) {
  console.log(`Only ${ids.length} songs found in that playlist; need at least ${SONGS}.`)
  process.exit(1)
}
const perConfig = Math.min(SONGS, Math.floor(ids.length / configs.length))
if (perConfig < SONGS) console.log(`The playlist has ${ids.length} songs: using ${perConfig} per configuration.\n`)

// ---- 3. each configuration on its own songs ----
const results = []
let stop = false
for (const [ci, c] of configs.entries()) {
  if (stop) break
  if (ci > 0) await new Promise((r) => setTimeout(r, PAUSE_MS))
  const songs = ids.slice(ci * perConfig, (ci + 1) * perConfig)
  const queue = []
  for (let i = 0; i < songs.length; i += c.group) queue.push(songs.slice(i, i + c.group))
  const t0 = Date.now()
  const done = []
  const errors = {}
  let processes = 0
  const worker = async () => {
    for (let g = queue.shift(); g && !stop; g = queue.shift()) {
      processes++
      const urls = g.map((id) => `https://www.youtube.com/watch?v=${id}`)
      await ytdlp(
        ['--dump-json', '--skip-download', '--no-progress', '--no-playlist', '--ignore-errors', '-f', FORMAT, '--', ...urls],
        (l) => l.startsWith('{') && done.push(Date.now() - t0),
        (l) => {
          if (!/^ERROR:/.test(l)) return
          const k = kind(l)
          errors[k] = (errors[k] ?? 0) + 1
          if (k === 'rate limit') stop = true
        }
      )
    }
  }
  await Promise.all(Array.from({ length: c.workers }, worker))
  const total = Date.now() - t0
  const r = {
    configuration: c.label,
    songs: songs.length,
    ready: done.length,
    seconds: +(total / 1000).toFixed(1),
    songsPerMinute: +((done.length / total) * 60_000).toFixed(1),
    firstReadySeconds: done.length ? +(done[0] / 1000).toFixed(1) : null,
    halfReadySeconds: done.length >= songs.length / 2 ? +(done[Math.ceil(songs.length / 2) - 1] / 1000).toFixed(1) : null,
    processes,
    errors
  }
  results.push(r)
  console.log(`${r.configuration}\n  ${r.ready}/${r.songs} ready in ${r.seconds} s · ${r.songsPerMinute} songs/min · first after ${r.firstReadySeconds} s · ${processes} yt-dlp runs${Object.keys(errors).length ? ` · errors ${JSON.stringify(errors)}` : ''}\n`)
  if (stop) console.log('YouTube asked to slow down, so the benchmark stopped here (that is useful to know too: Stash would back off at this point).\n')
}

const file = join(process.cwd(), `prep-benchmark-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), platform: target, ytdlpStartMs: median(starts), deno: !!DENO, results }, null, 2))
console.log(`Saved ${file}`)
