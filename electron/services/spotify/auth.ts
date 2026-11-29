import { app, net, safeStorage, shell } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SpotifyStatus } from '../../../shared/types/accounts'

// "Connect Spotify" with the user's own Spotify developer app (its Client ID).
//
// Sign-in happens in the user's browser on accounts.spotify.com (PKCE, so no
// secret is stored). Spotify sends the browser back to a one-time listener on
// 127.0.0.1 that only waits for this sign-in. Tokens are encrypted with the
// system's credential store (safeStorage) before they're written to disk, and
// are never sent to the renderer.

export const REDIRECT_PORT = 43821
export const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}/callback`
const SCOPES = 'playlist-read-private playlist-read-collaborative user-library-read'
const CLIENT_ID = /^[0-9a-f]{32}$/i

interface Saved {
  clientId: string
  /** Encrypted JSON of the tokens (base64). */
  tokens?: string
  user?: { id: string; name: string }
}
interface Tokens {
  access: string
  refresh: string
  expires: number
}

const file = () => join(app.getPath('userData'), 'accounts', 'spotify.json')
let saved: Saved | null = null
let tokens: Tokens | null = null
let pending: { server: Server; cancel: () => void } | null = null

async function load(): Promise<Saved | null> {
  if (saved) return saved
  try {
    const v = JSON.parse(await readFile(file(), 'utf8')) as Saved
    if (typeof v.clientId !== 'string' || !CLIENT_ID.test(v.clientId)) return null
    saved = v
    if (v.tokens && safeStorage.isEncryptionAvailable()) {
      try {
        tokens = JSON.parse(safeStorage.decryptString(Buffer.from(v.tokens, 'base64'))) as Tokens
      } catch {
        tokens = null
      }
    }
    return saved
  } catch {
    return null
  }
}

async function persist(): Promise<void> {
  if (!saved) return
  const out: Saved = { clientId: saved.clientId, user: saved.user }
  // Without the system's encryption, sign-in still works for this session but isn't kept.
  if (tokens && safeStorage.isEncryptionAvailable()) out.tokens = safeStorage.encryptString(JSON.stringify(tokens)).toString('base64')
  await mkdir(join(app.getPath('userData'), 'accounts'), { recursive: true })
  await writeFile(file(), JSON.stringify(out, null, 2), 'utf8')
}

export async function spotifyStatus(): Promise<SpotifyStatus> {
  const s = await load()
  return {
    clientId: s?.clientId ?? null,
    connected: !!(s && tokens),
    user: s?.user?.name ?? null,
    signingIn: !!pending,
    redirectUri: REDIRECT_URI
  }
}

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function tokenRequest(body: Record<string, string>): Promise<Tokens> {
  const r = await net.fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString()
  })
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>
  if (!r.ok || typeof j.access_token !== 'string') throw new Error(typeof j.error_description === 'string' ? j.error_description : `sign-in failed (${r.status})`)
  return {
    access: j.access_token,
    refresh: typeof j.refresh_token === 'string' ? j.refresh_token : (tokens?.refresh ?? ''),
    expires: Date.now() + (typeof j.expires_in === 'number' ? j.expires_in : 3600) * 1000 - 60_000
  }
}

/**
 * Opens Spotify's sign-in page in the browser and waits (up to 3 minutes) for
 * the user to approve. Resolves with the new status, or an error message.
 */
export async function connectSpotify(clientId: unknown): Promise<{ ok: true; status: SpotifyStatus } | { ok: false; message: string }> {
  if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId.trim())) return { ok: false, message: 'That doesn’t look like a Client ID. It’s 32 letters and numbers, from your app’s page on developer.spotify.com.' }
  const id = clientId.trim().toLowerCase()
  pending?.cancel()

  const verifier = b64url(randomBytes(48))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const state = b64url(randomBytes(16))

  const code = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Sign-in timed out. Try again.')), 3 * 60_000)
    const server = createServer((req, res) => {
      const u = new URL(req.url ?? '/', REDIRECT_URI)
      if (u.pathname !== '/callback') {
        res.writeHead(404).end()
        return
      }
      const ok = u.searchParams.get('state') === state && !!u.searchParams.get('code')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" })
      res.end(
        `<!doctype html><meta charset="utf-8"><title>Stash</title><body style="font:15px system-ui;background:#0e0f11;color:#ecedee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2 style="margin:0 0 6px">${ok ? 'Spotify connected' : 'Sign-in didn’t finish'}</h2><p style="color:#9a9da3;margin:0">${ok ? 'You can close this tab and go back to Stash.' : 'Go back to Stash and try again.'}</p></div>`
      )
      if (ok) finish(null, u.searchParams.get('code')!)
      else finish(new Error(u.searchParams.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : 'Sign-in didn’t finish. Try again.'))
    })
    let done = false
    function finish(err: Error | null, value?: string) {
      if (done) return
      done = true
      clearTimeout(timer)
      server.close()
      pending = null
      if (err) reject(err)
      else resolve(value!)
    }
    server.on('error', () => finish(new Error(`Port ${REDIRECT_PORT} is busy. Close other apps using it and try again.`)))
    // Only this computer can reach the listener.
    server.listen(REDIRECT_PORT, '127.0.0.1', () => {
      const auth = new URL('https://accounts.spotify.com/authorize')
      auth.search = new URLSearchParams({
        client_id: id,
        response_type: 'code',
        redirect_uri: REDIRECT_URI,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        state,
        scope: SCOPES
      }).toString()
      void shell.openExternal(auth.toString())
    })
    pending = { server, cancel: () => finish(new Error('Sign-in was cancelled.')) }
  }).catch((e: Error) => e)

  if (code instanceof Error) return { ok: false, message: code.message }
  try {
    tokens = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: id, code_verifier: verifier })
    saved = { clientId: id }
    const me = await spotifyGet('/me')
    saved.user = { id: String(me.id ?? ''), name: String(me.display_name ?? me.id ?? 'Spotify user').slice(0, 80) }
    await persist()
    return { ok: true, status: await spotifyStatus() }
  } catch (e) {
    tokens = null
    return { ok: false, message: e instanceof Error ? e.message : 'Sign-in failed.' }
  }
}

export function cancelSpotifySignIn(): void {
  pending?.cancel()
}

export async function disconnectSpotify(): Promise<SpotifyStatus> {
  pending?.cancel()
  tokens = null
  saved = null
  await rm(file(), { force: true })
  return spotifyStatus()
}

async function accessToken(): Promise<string> {
  const s = await load()
  if (!s || !tokens) throw new SpotifyNotConnected()
  if (Date.now() < tokens.expires) return tokens.access
  if (!tokens.refresh) throw new SpotifyNotConnected()
  try {
    tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh, client_id: s.clientId })
    await persist()
    return tokens.access
  } catch {
    tokens = null
    await persist()
    throw new SpotifyNotConnected()
  }
}

export class SpotifyNotConnected extends Error {}
export class SpotifyHttpError extends Error {
  constructor(public status: number) {
    super(`Spotify answered ${status}`)
  }
}

/** GET from the Spotify Web API (path like "/me/playlists?limit=50"). */
export async function spotifyGet(path: string): Promise<Record<string, unknown>> {
  if (!/^\/[A-Za-z0-9/_?=&,.()-]{1,400}$/.test(path)) throw new Error('bad path')
  const token = await accessToken()
  const r = await net.fetch(`https://api.spotify.com/v1${path}`, { headers: { Authorization: `Bearer ${token}` } })
  if (r.status === 401) {
    if (tokens) tokens.expires = 0
    const again = await net.fetch(`https://api.spotify.com/v1${path}`, { headers: { Authorization: `Bearer ${await accessToken()}` } })
    if (!again.ok) throw new SpotifyHttpError(again.status)
    return (await again.json()) as Record<string, unknown>
  }
  if (!r.ok) throw new SpotifyHttpError(r.status)
  return (await r.json()) as Record<string, unknown>
}

export const isSpotifyConnected = async () => !!(await load()) && !!tokens
