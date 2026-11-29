// Streaming: song references, playlist link detection, and picking the right YouTube result.
import assert from 'node:assert/strict'
import { bestMatch, coreTitle, detectPlaylist, parseRef, scoreCandidate, searchQuery, sourceUrl, streamUrl } from '../../shared/stream'

// ---- references
assert.deepEqual(parseRef('yt:dQw4w9WgXcQ'), { kind: 'yt', id: 'dQw4w9WgXcQ' })
assert.deepEqual(parseRef('sc:flume/never-be-like-you'), { kind: 'sc', path: 'flume/never-be-like-you' })
assert.deepEqual(parseRef('sc:tracks/123456'), { kind: 'sc', path: 'tracks/123456' })
assert.deepEqual(parseRef('sp:4uLU6hMCjMI75M1A2tKUQC'), { kind: 'sp', id: '4uLU6hMCjMI75M1A2tKUQC' })
for (const bad of ['yt:short', 'yt:dQw4w9WgXcQ&x=1', 'sc:../../etc/passwd', 'sc:a/b/../c', 'sc:https://evil.com/x', 'file:C:/x', 'yt:--exec=calc', 'local:1234', 'sp:abc', 'sc:sets/x', '', 'yt:dQw4w9WgXcQ\n'])
  assert.equal(parseRef(bad), null, `rejects ${JSON.stringify(bad)}`)
assert.equal(sourceUrl('yt:dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
assert.equal(sourceUrl('sc:a-b/c_d'), 'https://soundcloud.com/a-b/c_d')
assert.equal(sourceUrl('sp:4uLU6hMCjMI75M1A2tKUQC'), null, 'Spotify songs are never streamed')
assert.equal(streamUrl('sc:a/b'), 'app-stream://a/sc%3Aa%2Fb')

// ---- links
assert.deepEqual(detectPlaylist('https://open.spotify.com/playlist/0JlxSGVExampl3Id123456?si=abc'), { service: 'spotify', id: 'playlist/0JlxSGVExampl3Id123456' })
assert.deepEqual(detectPlaylist('https://open.spotify.com/intl-es/album/4aawyAB9vmqN3uQ7FjRGTy'), { service: 'spotify', id: 'album/4aawyAB9vmqN3uQ7FjRGTy' })
assert.deepEqual(detectPlaylist('https://music.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG'), { service: 'ytmusic', id: 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG' })
assert.deepEqual(detectPlaylist('https://www.youtube.com/watch?v=abc&list=PL123abc'), { service: 'youtube', id: 'PL123abc' })
assert.deepEqual(detectPlaylist('https://soundcloud.com/odesza/sets/a-moment-apart'), { service: 'soundcloud', id: 'odesza/sets/a-moment-apart' })
assert.deepEqual(detectPlaylist('https://soundcloud.com/someone/likes'), { service: 'soundcloud', id: 'someone/likes' })
assert.equal(detectPlaylist('https://soundcloud.com/odesza/just-one-song'), null, 'a single track is not a playlist')
assert.equal(detectPlaylist('https://www.youtube.com/watch?v=abc'), null)
assert.equal(detectPlaylist('https://evil.com/playlist?list=PL1'), null)
assert.equal(detectPlaylist('javascript:alert(1)'), null)
assert.equal(detectPlaylist('https://open.spotify.com.evil.com/playlist/0JlxSGVExampl3Id123456'), null)
assert.equal(detectPlaylist('https://music.apple.com/us/playlist/chill/pl.u-abc')?.service, 'apple')

// ---- titles
assert.equal(coreTitle('Blinding Lights (feat. Someone) - Remastered 2011'), 'blinding lights')
assert.equal(coreTitle('Señorita'), 'senorita')
assert.equal(searchQuery({ title: 'Ivy', artist: 'Frank Ocean, Someone' }), 'Frank Ocean - Ivy')
assert.equal(searchQuery({ title: 'a\u0000b' }), 'a b')

// ---- matching: the official audio wins over live / sped up / covers
const want = { title: 'Ivy', artist: 'Frank Ocean', durationSec: 249 }
const results = [
  { id: 'aaaaaaaaaa1', title: 'Frank Ocean - Ivy (Live at Lollapalooza)', channel: 'fan uploads', durationSec: 300 },
  { id: 'aaaaaaaaaa2', title: 'Frank Ocean - Ivy (sped up)', channel: 'sped up songs', durationSec: 199 },
  { id: 'aaaaaaaaaa3', title: 'Ivy', channel: 'Frank Ocean - Topic', durationSec: 250 },
  { id: 'aaaaaaaaaa4', title: 'Ivy - Frank Ocean (cover)', channel: 'Jane Sings', durationSec: 245 }
]
assert.equal(bestMatch(want, results)?.id, 'aaaaaaaaaa3')
// The wanted song IS a remix: remix results aren't pushed down.
const remix = { title: 'Midnight City (Eric Prydz Remix)', artist: 'M83', durationSec: 360 }
assert.equal(bestMatch(remix, [{ id: 'bbbbbbbbbb1', title: 'M83 - Midnight City (Eric Prydz Remix)', channel: 'Eric Prydz', durationSec: 361 }, { id: 'bbbbbbbbbb2', title: 'M83 - Midnight City', channel: 'M83VEVO', durationSec: 244 }])?.id, 'bbbbbbbbbb1')
// Nothing close enough → no match rather than a wrong song.
assert.equal(bestMatch(want, [{ id: 'ccccccccccc', title: 'Top 10 summer hits 2026', channel: 'mix', durationSec: 3600 }]), null)
// Bad ids are never returned.
assert.equal(bestMatch(want, [{ id: 'not-an-id', title: 'Ivy', channel: 'Frank Ocean - Topic', durationSec: 249 }]), null)
assert.ok(scoreCandidate(want, results[2]!) > scoreCandidate(want, results[0]!) + 20)

console.log('stream: refs, links and matching OK')

// ---- why a stream failed
import { classifyStreamError } from '../../shared/stream'
assert.equal(classifyStreamError('ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users.'), 'age')
assert.equal(classifyStreamError('ERROR: [youtube] abc: The uploader has not made this video available in your country'), 'region')
assert.equal(classifyStreamError('ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies'), 'bot')
assert.equal(classifyStreamError('ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader'), 'removed')
assert.equal(classifyStreamError('ERROR: [youtube] abc: Private video. Sign in if you\'ve been granted access'), 'private')
assert.equal(classifyStreamError('ERROR: unable to download video data: HTTP Error 403: Forbidden'), 'blocked')
assert.equal(classifyStreamError('timed out'), 'network')
assert.equal(classifyStreamError('something odd'), 'unknown')
console.log('stream: error reasons OK')

// ---- linking a song by hand
import { trackRefFromLink } from '../../shared/stream'
assert.equal(trackRefFromLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10'), 'yt:dQw4w9WgXcQ')
assert.equal(trackRefFromLink('https://youtu.be/dQw4w9WgXcQ?si=x'), 'yt:dQw4w9WgXcQ')
assert.equal(trackRefFromLink('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD'), 'yt:dQw4w9WgXcQ')
assert.equal(trackRefFromLink('https://youtube.com/shorts/dQw4w9WgXcQ'), 'yt:dQw4w9WgXcQ')
assert.equal(trackRefFromLink('https://soundcloud.com/odesza/a-moment-apart'), 'sc:odesza/a-moment-apart')
for (const bad of ['https://soundcloud.com/odesza/sets/x', 'https://soundcloud.com/odesza/likes', 'https://youtube.com/watch?v=short', 'https://evil.com/watch?v=dQw4w9WgXcQ', 'javascript:alert(1)', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC'])
  assert.equal(trackRefFromLink(bad), null, bad)
console.log('stream: manual links OK')
