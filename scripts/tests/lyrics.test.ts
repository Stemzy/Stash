// Lyrics: LRC reading, word fill, cleaning song names, picking a result. (Made-up lyrics only.)
import assert from 'node:assert/strict'
import { hasWords, usableLines, activeLine, cleanArtist, cleanTitle, lineProgress, lyricsQueries, parseLrc, scoreLyrics, similarity, toLyrics, LYRICS_THRESHOLD } from '../../shared/lyrics'

// ---- LRC ----
const lrc = ['[ar:Someone]', '[offset:+500]', '[00:12.50]first made-up line', '[00:15.00]', '[00:16.00]', '[00:20.25][01:00.00]a chorus line', '[00:18.000]third line', 'not a lyric'].join('\n')
const lines = parseLrc(lrc)
assert.deepEqual(
  lines.map((l) => [l.t, l.text]),
  [
    [12, 'first made-up line'],
    [14.5, ''],
    [17.5, 'third line'],
    [19.75, 'a chorus line'],
    [59.5, 'a chorus line']
  ],
  'stamps, offset, several stamps on one line, one break kept'
)
const words = parseLrc('[00:01.00]<00:01.00>hey <00:01.50>there <00:02.40>you')
assert.deepEqual(words[0]!.words!.map((w) => [w.t, w.text.trim()]), [[1, 'hey'], [1.5, 'there'], [2.4, 'you']])
assert.equal(words[0]!.text, 'hey there you')

assert.equal(activeLine(lines, 5), -1)
assert.equal(activeLine(lines, 12), 0)
assert.equal(activeLine(lines, 19), 2)
assert.equal(activeLine(lines, 300), 4)

// Word fill: from the stamps…
let p = lineProgress(words[0]!, undefined, 1.75)
assert.equal(p.word, 1)
assert.ok(Math.abs(p.frac - 0.25 / 0.9) < 0.01)
// …or spread over the line by length.
const plainLine = { t: 10, text: 'aa bbbb' }
p = lineProgress(plainLine, { t: 20, text: 'x' }, 10.1)
assert.equal(p.word, 0)
p = lineProgress(plainLine, { t: 20, text: 'x' }, 30)
assert.deepEqual([p.word, p.frac], [1, 1])
// …at a singing pace: a 30-letter line with a 10 s gap is filled within ~3 s, not spread over the gap.
const sung = { t: 0, text: 'aaaaa bbbbb ccccc ddddd eeeee fffff' }
p = lineProgress(sung, { t: 10, text: 'x' }, 3.1)
assert.deepEqual([p.word, p.frac], [5, 1])
p = lineProgress(sung, { t: 10, text: 'x' }, 1.5)
assert.ok(p.word >= 2 && p.word <= 3)
// A short gap still finishes just before the next line.
p = lineProgress(sung, { t: 2, text: 'x' }, 1.85)
assert.deepEqual([p.word, p.frac], [5, 1])

// ---- names ----
assert.equal(cleanTitle('Blue Hour (Official Music Video)'), 'Blue Hour')
assert.equal(cleanTitle('Blue Hour [Lyrics] | Night Album'), 'Blue Hour')
assert.equal(cleanTitle('Blue Hour (feat. Rook)'), 'Blue Hour')
assert.equal(cleanTitle('Blue Hour - Remastered 2011'), 'Blue Hour')
assert.equal(cleanTitle('Blue Hour (Live)'), 'Blue Hour (Live)', 'a version stays: it is a different recording')
assert.equal(cleanArtist('Mia Lane - Topic'), 'Mia Lane')
assert.equal(cleanArtist('MiaLaneVEVO'), 'MiaLane')
assert.equal(similarity('MiaLane', 'Mia Lane'), 1)
assert.deepEqual(lyricsQueries('Mia Lane - Blue Hour (Official Video)', 'MiaLaneVEVO')[0], { track: 'Blue Hour', artist: 'Mia Lane' })
assert.deepEqual(lyricsQueries('Blue Hour', 'Mia Lane - Topic'), [{ track: 'Blue Hour', artist: 'Mia Lane' }])
assert.deepEqual(lyricsQueries('Blue Hour - Mia Lane', 'Mia Lane')[0], { track: 'Blue Hour', artist: 'Mia Lane' }, '"Title - Artist" when the channel says so')

// ---- picking ----
const want = { title: 'Blue Hour', artist: 'Mia Lane', durationSec: 200 }
const synced = { trackName: 'Blue Hour', artistName: 'Mia Lane', duration: 201, syncedLyrics: '[00:01.00]la la', plainLyrics: 'la la' }
const live = { trackName: 'Blue Hour (Live)', artistName: 'Mia Lane', duration: 199, syncedLyrics: '[00:01.00]la', plainLyrics: 'la' }
const plainOnly = { trackName: 'Blue Hour', artistName: 'Mia Lane', duration: 200, plainLyrics: 'la la' }
const other = { trackName: 'Blue Hour', artistName: 'Somebody Else', duration: 200, syncedLyrics: '[00:01.00]x' }
assert.ok(scoreLyrics(want, synced) > scoreLyrics(want, plainOnly), 'synced first')
assert.ok(scoreLyrics(want, synced) > scoreLyrics(want, live), 'not the live version')
assert.equal(scoreLyrics(want, other), -1, 'another artist')
assert.equal(scoreLyrics(want, { ...synced, duration: 260 }), -1, 'a much longer recording')
assert.ok(scoreLyrics(want, synced) > LYRICS_THRESHOLD)
// Timing is only used when the lengths fit (else it would drift): plain text instead.
assert.ok(toLyrics(synced, want).synced)
const off = toLyrics({ ...synced, duration: 210 }, want)
assert.equal(off.synced, null)
assert.equal(off.plain, 'la la')
assert.equal(toLyrics({ trackName: 'Blue Hour', instrumental: true }, want).instrumental, true)

// Only real words count; placeholders and plain text keep the usual layout.
assert.equal(hasWords('♪'), false)
assert.equal(hasWords('(Instrumental)'), false)
assert.equal(hasWords('[Music] ♫'), false)
assert.equal(hasWords('…'), false)
assert.equal(hasWords('made up words'), true)
const sy = (lines: string[], d = 200) => ({ synced: lines.map((text, i) => ({ t: i * 3, text })), plain: null, instrumental: false, durationSec: d, source: 'LRCLIB' as const })
assert.equal(usableLines(sy(['♪', '']), 200), null, 'only a ♪: no lyrics')
assert.equal(usableLines(sy(['(Instrumental)']), 200), null)
assert.equal(usableLines({ ...sy([]), synced: null, plain: 'some words' }, 200), null, 'plain text only: no lyrics view')
assert.equal(usableLines(sy(['made up words'], 200), 230), null, 'timing for another length')
assert.deepEqual(usableLines(sy(['♪', 'made up words'], 200), 201)!.map((l) => l.text), ['', 'made up words'], 'placeholders become breaks')
const inst = toLyrics({ trackName: 'Blue Hour', syncedLyrics: '[00:01.00]♪', plainLyrics: '♪' }, want)
assert.equal(inst.synced, null)
assert.equal(inst.plain, null)
assert.equal(inst.instrumental, true)

console.log('lyrics: LRC, word fill, song names, matching, placeholders OK')
