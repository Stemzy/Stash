// Playlists: create, add (no duplicates), likes, and safe loading of saved data.
import assert from 'node:assert/strict'
import { mosaicOf, parseState, playlists, playlistsStore, trackFromItem, NAME_MAX } from '../../src/features/playlists/model'

const item = (id: string, art?: string) =>
  trackFromItem({ id, kind: 'audio', title: `Song ${id}`, creator: 'Artist', durationSec: 180, thumbnailUrl: art, extractor: 'youtube', ext: 'mp3', sizeBytes: 1, addedAt: '', mediaUrl: '' })

const p = playlists.create('  Late night drives with a very long name  ', 'For the road')
assert.equal(p.name.length <= NAME_MAX, true)
assert.equal(p.name, 'Late night drives wi')
assert.equal(playlists.add(p.id, [item('a', 'https://x/1.jpg'), item('b', 'https://x/2.jpg'), item('a')]), 2, 'duplicates in one add are skipped')
assert.equal(playlists.add(p.id, [item('b'), item('c', 'https://x/1.jpg')]), 1, 'songs already in the playlist are skipped')
const got = playlistsStore.get().playlists.find((x) => x.id === p.id)!
assert.deepEqual(got.tracks.map((t) => t.ref), ['local:a', 'local:b', 'local:c'])
assert.deepEqual(mosaicOf(got.tracks), ['https://x/1.jpg', 'https://x/2.jpg'], 'mosaic uses different covers only')

playlists.removeTrack(p.id, 'local:b')
assert.equal(playlistsStore.get().playlists.find((x) => x.id === p.id)!.tracks.length, 2)
playlists.edit(p.id, { name: '', description: 'new' })
assert.equal(playlistsStore.get().playlists.find((x) => x.id === p.id)!.name, 'Late night drives wi', 'an empty rename keeps the old name')

assert.equal(playlists.toggleLike(item('z')), true)
assert.equal(playlists.toggleLike(item('y')), true)
assert.deepEqual(playlistsStore.get().liked.map((t) => t.ref), ['local:y', 'local:z'], 'newest like first')
assert.equal(playlists.toggleLike(item('z')), false)
assert.equal(playlists.isLiked('local:z'), false)

playlists.remove(p.id)
assert.equal(playlistsStore.get().playlists.length, 0)

// Loading saved data: bad entries are dropped, unsafe images removed.
const s = parseState(
  JSON.stringify({
    playlists: [
      { id: 'ok-1', name: 'Mix\u0007', description: 'd', tracks: [{ ref: 'local:1', title: 'A', artworkUrl: 'javascript:alert(1)' }, { ref: 'local:1', title: 'dup' }, { ref: 'bad ref', title: 'x' }] },
      { id: '../../etc', name: 'evil' },
      'nonsense'
    ],
    liked: [{ ref: 'local:2', title: 'B', artworkUrl: 'https://i.ytimg.com/vi/x/hq.jpg', durationSec: -5 }]
  })
)
assert.equal(s.playlists.length, 1)
assert.equal(s.playlists[0]!.name, 'Mix')
assert.equal(s.playlists[0]!.tracks.length, 1)
assert.equal(s.playlists[0]!.tracks[0]!.artworkUrl, undefined)
assert.equal(s.liked[0]!.artworkUrl, 'https://i.ytimg.com/vi/x/hq.jpg')
assert.equal(s.liked[0]!.durationSec, undefined)
assert.deepEqual(parseState('not json'), { playlists: [], liked: [] })

console.log('playlists: create, add, likes and loading OK')
