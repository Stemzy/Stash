// Turning what services send back into a list of songs. Pure functions, so
// they're tested on their own; every field is checked, nothing is trusted.

import type { ImportTrack } from '../../../shared/stream'

const s = (v: unknown, max = 300) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '')
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
const httpsImg = (v: unknown) => (typeof v === 'string' && /^https:\/\/[^\s"'<>]{1,1000}$/.test(v) ? v : undefined)

export interface ParsedList {
  name: string
  description?: string
  coverUrl?: string
  tracks: ImportTrack[]
  total?: number
}

// ---- Spotify's public embed page --------------------------------------------------

/** Finds the JSON Spotify puts in its embed page (<script id="__NEXT_DATA__">). */
export function spotifyEmbedJson(html: string): unknown {
  const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)
  if (!m) return null
  try {
    return JSON.parse(m[1]!)
  } catch {
    return null
  }
}

/** Searches the page data for the playlist/album object (the one with a trackList). */
function findEntity(v: unknown, depth = 0): Record<string, unknown> | null {
  if (!v || typeof v !== 'object' || depth > 12) return null
  const o = v as Record<string, unknown>
  if (Array.isArray(o.trackList)) return o
  for (const k of Object.keys(o)) {
    const hit = findEntity(o[k], depth + 1)
    if (hit) return hit
  }
  return null
}

function biggestImage(v: unknown): string | undefined {
  const list = Array.isArray(v) ? v : v && typeof v === 'object' && Array.isArray((v as { sources?: unknown }).sources) ? (v as { sources: unknown[] }).sources : []
  let best: { url?: string; w: number } = { w: -1 }
  for (const x of list) {
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    const url = httpsImg(o.url)
    const w = n(o.width) ?? n(o.maxWidth) ?? 0
    if (url && w > best.w) best = { url, w }
  }
  return best.url
}

export function parseSpotifyEmbed(html: string): ParsedList | null {
  const e = findEntity(spotifyEmbedJson(html))
  if (!e) return null
  const tracks: ImportTrack[] = []
  for (const t of e.trackList as unknown[]) {
    if (!t || typeof t !== 'object') continue
    const o = t as Record<string, unknown>
    const id = s(o.uri).match(/^spotify:track:([A-Za-z0-9]{22})$/)?.[1]
    const title = s(o.title)
    if (!id || !title) continue
    const ms = n(o.duration)
    tracks.push({ ref: `sp:${id}`, title, artist: s(o.subtitle, 200).replace(/ /g, ' ') || undefined, durationSec: ms ? Math.round(ms / 1000) : undefined })
  }
  const visual = e.visualIdentity as Record<string, unknown> | undefined
  return {
    name: s(e.name) || s(e.title) || 'Spotify playlist',
    coverUrl: biggestImage(e.coverArt) ?? biggestImage(visual?.image),
    tracks
  }
}

// ---- Spotify Web API ----------------------------------------------------------------

/** One playlist/album/liked item from the API (field names changed in 2026: track → item). */
export function spotifyApiTrack(v: unknown, albumCover?: string): ImportTrack | null {
  if (!v || typeof v !== 'object') return null
  const wrap = v as Record<string, unknown>
  const t = (wrap.item ?? wrap.track ?? wrap) as Record<string, unknown> | null
  if (!t || typeof t !== 'object' || (t.type !== undefined && t.type !== 'track')) return null
  const id = s(t.id)
  if (!/^[A-Za-z0-9]{22}$/.test(id) || t.is_local === true) return null
  const artists = Array.isArray(t.artists) ? (t.artists as unknown[]).map((a) => s((a as Record<string, unknown>)?.name, 100)).filter(Boolean) : []
  const ms = n(t.duration_ms)
  const album = t.album as Record<string, unknown> | undefined
  return {
    ref: `sp:${id}`,
    title: s(t.name) || 'Untitled',
    artist: artists.join(', ') || undefined,
    durationSec: ms ? Math.round(ms / 1000) : undefined,
    artworkUrl: smallestUsefulImage(album?.images) ?? albumCover
  }
}

/** A ~300px image: big enough for covers, small enough to load fast. */
export function smallestUsefulImage(v: unknown): string | undefined {
  if (!Array.isArray(v)) return undefined
  const imgs = v.flatMap((x) => {
    const o = x as Record<string, unknown>
    const url = httpsImg(o?.url)
    return url ? [{ url, w: n(o.width) ?? 640 }] : []
  })
  imgs.sort((a, b) => a.w - b.w)
  return (imgs.find((i) => i.w >= 280) ?? imgs[imgs.length - 1])?.url
}

// ---- yt-dlp playlists (YouTube, YouTube Music, SoundCloud) -------------------------

const YT_ID = /^[A-Za-z0-9_-]{11}$/

export function parseYtdlpPlaylist(j: Record<string, unknown>, service: 'youtube' | 'ytmusic' | 'soundcloud'): ParsedList {
  const tracks: ImportTrack[] = []
  const seen = new Set<string>()
  const entries = Array.isArray(j.entries) ? (j.entries as unknown[]) : []
  for (const x of entries) {
    if (!x || typeof x !== 'object') continue
    const e = x as Record<string, unknown>
    let ref: string | null = null
    if (service === 'soundcloud') {
      const url = s(e.webpage_url, 600) || s(e.url, 600)
      const m = url.match(/^https:\/\/(?:www\.|m\.)?soundcloud\.com\/([A-Za-z0-9_-]{1,100}\/[A-Za-z0-9_-]{1,200})\/?(?:\?.*)?$/)
      const api = url.match(/^https:\/\/api(?:-v2)?\.soundcloud\.com\/tracks\/(\d{1,15})/)
      ref = m ? `sc:${m[1]}` : api ? `sc:tracks/${api[1]}` : null
    } else {
      const id = s(e.id)
      ref = YT_ID.test(id) ? `yt:${id}` : null
    }
    if (!ref || seen.has(ref)) continue
    const title = s(e.title)
    // Deleted/private videos in a YouTube playlist come through with these titles.
    if (!title || /^\[(deleted|private) video\]$/i.test(title)) continue
    seen.add(ref)
    const channel = (s(e.channel, 200) || s(e.uploader, 200) || s(e.artist, 200)).replace(/\s+-\s+Topic$/, '')
    const thumbs = Array.isArray(e.thumbnails) ? e.thumbnails : []
    tracks.push({
      ref,
      title,
      artist: channel || undefined,
      durationSec: n(e.duration) ? Math.round(n(e.duration)!) : undefined,
      artworkUrl: ref.startsWith('yt:') ? `https://i.ytimg.com/vi/${ref.slice(3)}/mqdefault.jpg` : (httpsImg(e.thumbnail) ?? smallestUsefulImage(thumbs))
    })
  }
  const thumbs = Array.isArray(j.thumbnails) ? j.thumbnails : []
  return {
    name: s(j.title) || 'Playlist',
    description: s(j.description, 300) || undefined,
    coverUrl: smallestUsefulImage(thumbs) ?? tracks[0]?.artworkUrl,
    tracks,
    total: n(j.playlist_count)
  }
}

/** yt-dlp search results (ytsearchN:) as match candidates. */
export function parseSearch(j: Record<string, unknown>): { id: string; title: string; channel?: string; durationSec?: number }[] {
  const entries = Array.isArray(j.entries) ? (j.entries as unknown[]) : []
  return entries.flatMap((x) => {
    const e = x as Record<string, unknown>
    const id = s(e?.id)
    if (!YT_ID.test(id)) return []
    return [{ id, title: s(e.title), channel: s(e.channel, 200) || s(e.uploader, 200) || undefined, durationSec: n(e.duration) }]
  })
}
