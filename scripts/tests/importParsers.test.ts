// Playlist readers: Spotify's embed page, the Spotify API (old and 2026 field names), yt-dlp playlists and search.
import assert from 'node:assert/strict'
import { parseSearch, parseSpotifyEmbed, parseYtdlpPlaylist, spotifyApiTrack } from '../../electron/services/stream/parsers'

// Spotify embed page (shape of open.spotify.com/embed/playlist/…)
const data = {
  props: {
    pageProps: {
      state: {
        data: {
          entity: {
            type: 'playlist',
            name: 'Late Night <Drive>',
            coverArt: { sources: [{ url: 'https://image-cdn-fa.spotifycdn.com/image/small', width: 60 }, { url: 'https://image-cdn-fa.spotifycdn.com/image/big', width: 640 }] },
            trackList: [
              { uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', title: 'Ivy', subtitle: 'Frank Ocean', duration: 249_191 },
              { uri: 'spotify:episode:4uLU6hMCjMI75M1A2tKUQC', title: 'A podcast', subtitle: 'x', duration: 1000 },
              { uri: 'spotify:track:bad', title: 'Broken' },
              { uri: 'spotify:track:7qiZfU4dY1lWllzX7mPBI3', title: 'Shape of You', subtitle: 'Ed Sheeran', duration: 233_712 }
            ]
          }
        }
      }
    }
  }
}
const html = `<!doctype html><html><head></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`
const sp = parseSpotifyEmbed(html)!
assert.equal(sp.name, 'Late Night <Drive>')
assert.equal(sp.coverUrl, 'https://image-cdn-fa.spotifycdn.com/image/big')
assert.deepEqual(
  sp.tracks.map((t) => [t.ref, t.title, t.artist, t.durationSec]),
  [
    ['sp:4uLU6hMCjMI75M1A2tKUQC', 'Ivy', 'Frank Ocean', 249],
    ['sp:7qiZfU4dY1lWllzX7mPBI3', 'Shape of You', 'Ed Sheeran', 234]
  ]
)
assert.equal(parseSpotifyEmbed('<html>no data</html>'), null)
assert.equal(parseSpotifyEmbed('<script id="__NEXT_DATA__">{broken</script>'), null)

// Spotify API items: 2026 "item" and older "track"
const apiNew = { item: { type: 'track', id: '4uLU6hMCjMI75M1A2tKUQC', name: 'Ivy', duration_ms: 249_191, artists: [{ name: 'Frank Ocean' }], album: { images: [{ url: 'https://i.scdn.co/image/640', width: 640 }, { url: 'https://i.scdn.co/image/300', width: 300 }, { url: 'https://i.scdn.co/image/64', width: 64 }] } } }
assert.deepEqual(spotifyApiTrack(apiNew), { ref: 'sp:4uLU6hMCjMI75M1A2tKUQC', title: 'Ivy', artist: 'Frank Ocean', durationSec: 249, artworkUrl: 'https://i.scdn.co/image/300' })
assert.equal(spotifyApiTrack({ track: { ...apiNew.item, artists: [{ name: 'A' }, { name: 'B' }] } })!.artist, 'A, B')
assert.equal(spotifyApiTrack({ item: { type: 'episode', id: '4uLU6hMCjMI75M1A2tKUQC', name: 'pod' } }), null)
assert.equal(spotifyApiTrack({ track: { id: '4uLU6hMCjMI75M1A2tKUQC', name: 'local', is_local: true } }), null)
assert.equal(spotifyApiTrack({ item: { ...apiNew.item, album: { images: [{ url: 'javascript:alert(1)' }] } } })!.artworkUrl, undefined)

// yt-dlp: YouTube playlist (flat)
const yt = parseYtdlpPlaylist(
  {
    title: 'Chill mix',
    playlist_count: 4,
    entries: [
      { id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', channel: 'Rick Astley - Topic', duration: 213.4 },
      { id: 'dQw4w9WgXcQ', title: 'duplicate', channel: 'x' },
      { id: 'aaaaaaaaaaa', title: '[Deleted video]' },
      { id: '--exec=calc', title: 'evil' }
    ]
  },
  'youtube'
)
assert.deepEqual(yt.tracks.map((t) => [t.ref, t.artist, t.durationSec]), [['yt:dQw4w9WgXcQ', 'Rick Astley', 213]])
assert.equal(yt.tracks[0]!.artworkUrl, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg')
assert.equal(yt.total, 4)

// yt-dlp: SoundCloud set
const sc = parseYtdlpPlaylist(
  {
    title: 'A Moment Apart',
    entries: [
      { webpage_url: 'https://soundcloud.com/odesza/a-moment-apart', title: 'A Moment Apart', uploader: 'ODESZA', duration: 234, thumbnail: 'https://i1.sndcdn.com/artworks-x-t500x500.jpg' },
      { url: 'https://api.soundcloud.com/tracks/123456789', title: 'Line of Sight', uploader: 'ODESZA' },
      { webpage_url: 'https://evil.com/odesza/x', title: 'nope' },
      { webpage_url: 'https://soundcloud.com/odesza/../../etc', title: 'nope' }
    ]
  },
  'soundcloud'
)
assert.deepEqual(sc.tracks.map((t) => t.ref), ['sc:odesza/a-moment-apart', 'sc:tracks/123456789'])

// yt-dlp search
assert.deepEqual(parseSearch({ entries: [{ id: 'dQw4w9WgXcQ', title: 'x', channel: 'c', duration: 10 }, { id: 'bad', title: 'y' }] }), [{ id: 'dQw4w9WgXcQ', title: 'x', channel: 'c', durationSec: 10 }])

console.log('import parsers: Spotify page + API, YouTube, SoundCloud and search OK')
