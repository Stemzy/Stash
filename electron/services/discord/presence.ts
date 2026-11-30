import { connect, type Socket } from 'node:net'
import { join } from 'node:path'
import type { DiscordPresence, DiscordStatus } from '../../../shared/types/discord'

// "Listening to Stash" on Discord, like Spotify's card: the song, the artist, the
// cover and a progress bar — only while music plays. Talks to the Discord desktop
// app on this computer through its local connection (a named pipe), the same way
// Discord's own Rich Presence libraries do. Nothing goes over the internet from
// Stash; Discord shows it to your friends.
//
// Frames: 4-byte opcode + 4-byte length (little-endian) + JSON.
//   0 handshake · 1 frame (commands / events) · 2 close · 3 ping · 4 pong

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 } as const
/** Discord allows about 5 updates per 20 s: never faster than one every 4 s (the latest wins). */
const MIN_GAP_MS = 4000
const RETRY_MS = 15_000

let clientId = ''
let enabled = false
let socket: Socket | null = null
let ready = false
/** A connection attempt is under way (so a second one doesn't start). */
let opening = false
let status: DiscordStatus = { state: 'off' }
let wanted: DiscordPresence | null = null
let sentKey = ''
let lastSend = 0
let sendTimer: ReturnType<typeof setTimeout> | undefined
let retryTimer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<(s: DiscordStatus) => void>()

function setStatus(s: DiscordStatus): void {
  status = s
  for (const l of listeners) l(s)
}

export function onDiscordStatus(fn: (s: DiscordStatus) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export const discordStatus = (): DiscordStatus => status

const pipePath = (i: number) =>
  process.platform === 'win32' ? `\\\\?\\pipe\\discord-ipc-${i}` : join(process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || '/tmp', `discord-ipc-${i}`)

function frame(op: number, data: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(data), 'utf8')
  const head = Buffer.alloc(8)
  head.writeInt32LE(op, 0)
  head.writeInt32LE(json.length, 4)
  return Buffer.concat([head, json])
}

function tryPipe(i: number): Promise<Socket | null> {
  return new Promise((resolve) => {
    const s = connect(pipePath(i))
    const fail = () => {
      s.destroy()
      resolve(null)
    }
    s.once('connect', () => {
      s.off('error', fail)
      resolve(s)
    })
    s.once('error', fail)
  })
}

async function open(): Promise<void> {
  if (socket || opening || !enabled || !clientId) return
  clearTimeout(retryTimer)
  setStatus({ state: 'connecting' })
  opening = true
  let s: Socket | null = null
  try {
    for (let i = 0; i < 10 && !s; i++) s = await tryPipe(i)
  } finally {
    opening = false
  }
  if (!enabled || !clientId) {
    s?.destroy()
    return
  }
  if (!s) {
    setStatus({ state: 'no-discord' })
    retryTimer = setTimeout(() => void open(), RETRY_MS)
    return
  }
  socket = s
  let buf = Buffer.alloc(0)
  s.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk])
    while (buf.length >= 8) {
      const op = buf.readInt32LE(0)
      const len = buf.readInt32LE(4)
      if (len < 0 || len > 1_000_000) return close('bad data')
      if (buf.length < 8 + len) break
      let msg: Record<string, unknown> = {}
      try {
        msg = JSON.parse(buf.subarray(8, 8 + len).toString('utf8')) as Record<string, unknown>
      } catch {
        /* ignore */
      }
      buf = buf.subarray(8 + len)
      handle(op, msg)
    }
  })
  s.on('close', () => close())
  s.on('error', () => close())
  s.write(frame(OP.HANDSHAKE, { v: 1, client_id: clientId }))
}

function handle(op: number, msg: Record<string, unknown>): void {
  if (op === OP.PING) socket?.write(frame(OP.PONG, msg))
  else if (op === OP.CLOSE) {
    // 4000: the Client ID isn't a Discord application.
    const code = Number(msg.code)
    close(code === 4000 || /client id/i.test(String(msg.message)) ? 'bad-id' : undefined)
  } else if (op === OP.FRAME) {
    if (msg.evt === 'READY') {
      ready = true
      const user = (msg.data as { user?: { global_name?: string; username?: string } } | undefined)?.user
      setStatus({ state: 'connected', user: user?.global_name || user?.username })
      sentKey = ''
      flush()
    } else if (msg.evt === 'ERROR') {
      const message = String((msg.data as { message?: string } | undefined)?.message ?? '')
      if (/client id|application/i.test(message)) close('bad-id')
    }
  }
}

function close(why?: string): void {
  const had = socket
  socket = null
  ready = false
  had?.destroy()
  clearTimeout(sendTimer)
  if (!enabled || !clientId) return setStatus({ state: 'off' })
  if (why === 'bad-id') return setStatus({ state: 'bad-id' })
  // Discord closed or restarted: try again in a while.
  setStatus({ state: 'no-discord' })
  clearTimeout(retryTimer)
  retryTimer = setTimeout(() => void open(), RETRY_MS)
}

const clip = (s: string, max: number) => {
  const t = s.replace(/[\u0000-\u001f]/g, ' ').trim()
  const c = t.length > max ? `${t.slice(0, max - 1)}…` : t
  return c.length === 1 ? `${c} ` : c // Discord wants at least 2 characters
}

function activityOf(p: DiscordPresence): Record<string, unknown> {
  const a: Record<string, unknown> = { type: 2, status_display_type: 0, details: clip(p.title, 128), instance: false }
  if (p.artist) a.state = clip(p.artist, 128)
  if (p.durationSec && p.startedAt) a.timestamps = { start: Math.round(p.startedAt), end: Math.round(p.startedAt + p.durationSec * 1000) }
  if (p.artworkUrl) a.assets = { large_image: p.artworkUrl, large_text: clip(p.album || p.title, 128) }
  return a
}

function flush(): void {
  clearTimeout(sendTimer)
  if (!enabled) return
  if (!socket) return void open()
  if (!ready) return
  const key = wanted ? JSON.stringify(activityOf(wanted)) : 'none'
  if (key === sentKey) return
  const wait = lastSend + MIN_GAP_MS - Date.now()
  if (wait > 0) {
    sendTimer = setTimeout(flush, wait)
    return
  }
  lastSend = Date.now()
  sentKey = key
  socket.write(frame(OP.FRAME, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, ...(wanted ? { activity: activityOf(wanted) } : {}) }, nonce: `${Date.now()}-${Math.random()}` }))
}

// ---- from the app ---------------------------------------------------------------

export function configureDiscord(c: unknown): void {
  const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>
  const id = typeof o.clientId === 'string' && /^\d{17,20}$/.test(o.clientId.trim()) ? o.clientId.trim() : ''
  const on = o.enabled === true && !!id
  if (id !== clientId || on !== enabled) {
    clientId = id
    enabled = on
    clearTimeout(retryTimer)
    if (socket) close()
    else setStatus({ state: enabled ? 'connecting' : 'off' })
    if (enabled) void open()
  }
}

/** What's playing (null: nothing, or paused — the card disappears). Checked here, not trusted. */
export function setDiscordPresence(raw: unknown): void {
  let p: DiscordPresence | null = null
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>
    const s = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : undefined)
    const title = s(o.title, 300)
    const art = s(o.artworkUrl, 300)
    if (title)
      p = {
        title,
        artist: s(o.artist, 300),
        album: s(o.album, 300),
        // Only public https images (Discord fetches them); local files show the app's icon instead.
        artworkUrl: art && /^https:\/\/[^\s]+$/.test(art) && art.length <= 256 ? art : undefined,
        startedAt: typeof o.startedAt === 'number' && Number.isFinite(o.startedAt) ? o.startedAt : undefined,
        durationSec: typeof o.durationSec === 'number' && o.durationSec > 0 && o.durationSec < 86_400 ? o.durationSec : undefined
      }
  }
  wanted = p
  flush()
}

/** On quit: take the card down and close the connection. */
export function closeDiscord(): void {
  enabled = false
  clearTimeout(retryTimer)
  clearTimeout(sendTimer)
  if (socket && ready) socket.write(frame(OP.FRAME, { cmd: 'SET_ACTIVITY', args: { pid: process.pid }, nonce: 'bye' }))
  socket?.end()
  socket = null
}
