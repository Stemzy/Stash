// Large-playlist preparation: grouped workers, aging, adaptive workers, the recording index.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Cancelled, Scheduler } from '../../electron/services/stream/scheduler'
import { Adaptive } from '../../electron/services/stream/adaptive'
import { RecordingIndex, songKey } from '../../electron/services/stream/recording-index'

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

async function groups() {
  // Background jobs of a group go to one worker together; it counts as one slot.
  const s = new Scheduler({ background: 2, foreground: 3 })
  const calls: string[][] = []
  const release: (() => void)[] = []
  s.defineGroup('yt', {
    size: () => 3,
    exec: async (refs, done) => {
      calls.push(refs)
      await new Promise<void>((r) => release.push(r))
      for (const r of refs) done(r, { ok: true, value: r.toUpperCase() })
    }
  })
  const got = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((r) => s.run(`lookup:${r}`, r, 5, async () => 'single', 'yt'))
  await tick()
  assert.deepEqual(calls, [['a', 'b', 'c'], ['d', 'e', 'f']], 'two workers of three; the seventh waits')
  assert.equal(s.counts().workers, 2)
  release.shift()!()
  assert.equal(await got[0], 'A')
  await tick()
  assert.deepEqual(calls[2], ['g'], 'a freed worker takes the rest')
  release.splice(0).forEach((r) => r())
  await tick()
  release.splice(0).forEach((r) => r())
  assert.equal(await got[6], 'G')

  // Songs a worker never answers fail (so the caller can retry), the others keep their answers.
  const s2 = new Scheduler({ background: 1, foreground: 3 })
  s2.defineGroup('yt', { size: () => 3, exec: async (refs, done) => done(refs[0]!, { ok: true, value: 1 }) })
  const [x, y] = [s2.run('lookup:x', 'x', 5, async () => 0, 'yt'), s2.run('lookup:y', 'y', 5, async () => 0, 'yt')]
  assert.equal(await x, 1)
  await assert.rejects(y, /no answer/)

  // A worker is stopped once nothing it's still doing is wanted (playlist closed).
  const s3 = new Scheduler({ background: 1, foreground: 3 })
  let aborted = false
  s3.defineGroup('yt', {
    size: () => 2,
    exec: (refs, _done, signal) =>
      new Promise<void>((r) => {
        signal.addEventListener('abort', () => {
          aborted = true
          r()
        })
      })
  })
  const p = s3.run('lookup:p', 'p', 5, async () => 0, 'yt')
  void s3.run('lookup:q', 'q', 5, async () => 0, 'yt').catch(() => undefined)
  await tick()
  s3.cancelBackground(new Set(['p']))
  assert.equal(aborted, false, 'still doing p, which is wanted')
  s3.cancelBackground(new Set())
  await tick()
  assert.equal(aborted, true)
  await assert.rejects(p, (e) => e instanceof Cancelled)

  // A song you click isn't put in a group (it runs on its own, at once).
  const s4 = new Scheduler({ background: 0, foreground: 3 })
  s4.defineGroup('yt', { size: () => 5, exec: async () => assert.fail('no group for P0') })
  assert.equal(await s4.run('lookup:z', 'z', 0, async () => 'own', 'yt'), 'own')
}

async function aging() {
  // A P6 job waiting long enough moves ahead of newer P5 work, but never above P3.
  let now = 0
  const s = new Scheduler({ background: 1, foreground: 3, agingMs: 1000, now: () => now })
  const order: string[] = []
  let open!: () => void
  void s.run('k:block', 'block', 5, () => new Promise<void>((r) => (open = r)))
  await tick()
  void s.run('k:old', 'old', 6, async () => void order.push('old'))
  now = 2500 // old has waited 2.5 levels: 6 → 4
  void s.run('k:new5', 'new5', 5, async () => void order.push('new5'))
  void s.run('k:p3', 'p3', 3, async () => void order.push('p3'))
  await tick()
  open()
  await tick(5)
  assert.deepEqual(order, ['p3', 'old', 'new5'])
}

function adaptive() {
  let now = 0
  const a = new Adaptive(() => now)
  a.configure('performance', true)
  assert.equal(a.slots, 3, 'performance starts at 3')
  // Steady 30 songs/min at 3 workers → tries 4.
  const run = (n: number, perMin: number) => {
    for (let i = 0; i < n; i++) {
      now += 60_000 / perMin
      a.record(true)
    }
  }
  run(8, 30)
  assert.equal(a.slots, 4, 'faster is worth trying')
  run(10, 31) // barely faster at 4
  assert.equal(a.slots, 3, 'no real gain → back to 3')
  run(10, 30)
  assert.equal(a.slots, 3, 'stays under the ceiling for a while')
  // Rate limit → minimum and a pause that doubles.
  a.record(false, true)
  assert.equal(a.slots, 2)
  assert.equal(a.allowed(), 0, 'paused')
  now += 61_000
  assert.equal(a.allowed(), 2)
  a.record(false, true)
  assert.ok(a.pausedUntil - now >= 119_000, 'second pause is longer')
  // Stalled playback → one fewer.
  const b = new Adaptive(() => now)
  b.configure('performance', true)
  b.rebuffer()
  assert.equal(b.slots, 2)
  // Many failures → one fewer.
  const c = new Adaptive(() => now)
  c.configure('balanced', true)
  c.configure('performance', true)
  for (let i = 0; i < 8; i++) {
    now += 2000
    c.record(i % 2 === 0)
  }
  assert.equal(c.slots, 2, 'half failed')
  // Fixed: stays at the mode's top.
  const d = new Adaptive(() => now)
  d.configure('balanced', false)
  for (let i = 0; i < 20; i++) {
    now += 2000
    d.record(true)
  }
  assert.equal(d.slots, 4)
  // Busy CPU → one fewer.
  d.cpu(0.97)
  assert.equal(d.slots, 3)
}

function index() {
  const dir = mkdtempSync(join(tmpdir(), 'ix-'))
  let now = 1_000_000_000_000
  const ix = new RecordingIndex(dir, () => now)
  ix.load()
  // Matches: by Spotify id, else exact title + main artist with a length within 2 s.
  ix.setMatch('sp:AAAAAAAAAAAAAAAAAAAAAA', songKey('Blue Hour', 'Mia Lane, Rook'), ['abcdefghijk'], 200)
  assert.deepEqual(ix.match('sp:AAAAAAAAAAAAAAAAAAAAAA', 'x'), ['abcdefghijk'])
  assert.deepEqual(ix.match('sp:BBBBBBBBBBBBBBBBBBBBBB', songKey('Blue Hour', 'Mia Lane'), 201), ['abcdefghijk'], 'same recording on a single')
  assert.equal(ix.match(undefined, songKey('Blue Hour', 'Mia Lane'), 260), undefined, 'a much longer version is a different recording')
  assert.equal(ix.match(undefined, songKey('Blue Hour - Remastered 2011', 'Mia Lane'), 200), undefined, 'a remaster is different')
  assert.equal(ix.match(undefined, songKey('Blue Hour (Live)', 'Mia Lane'), 200), undefined, 'a live version is different')
  assert.equal(songKey('Blue  Hour!', 'MIA LANE'), songKey('blue hour', 'Mia Lane'), 'case and punctuation don’t matter')
  // Validations: kept, but only for a while; passing trouble isn't kept at all.
  ix.setVerdict('yt:aaaaaaaaaaa', 'ok')
  ix.setVerdict('yt:bbbbbbbbbbb', 'age')
  ix.setVerdict('yt:ccccccccccc', 'network')
  assert.equal(ix.verdict('yt:aaaaaaaaaaa'), 'ok')
  assert.equal(ix.verdict('yt:ccccccccccc'), undefined)
  ix.played('yt:aaaaaaaaaaa')
  // Addresses: kept until they expire.
  ix.saveSource('0123456789abcdef0123', { expires: now + 3_600_000, info: { url: 'https://x/a', id: 'aaaaaaaaaaa' } })
  ix.saveSource('fedcba9876543210fedc', { expires: now + 60_000, info: { url: 'https://x/b' } })
  ix.flush()
  // A restart, an hour and a half later.
  now += 5_400_000
  const again = new RecordingIndex(dir, () => now)
  again.load()
  assert.equal(again.verdict('yt:aaaaaaaaaaa'), 'ok')
  assert.equal(again.verdict('yt:bbbbbbbbbbb'), 'age')
  assert.equal(again.rec('yt:aaaaaaaaaaa')?.n, 1)
  assert.deepEqual(again.match('sp:AAAAAAAAAAAAAAAAAAAAAA', 'x'), ['abcdefghijk'])
  assert.equal(again.source('0123456789abcdef0123'), undefined, 'expired after an hour')
  assert.equal(readdirSync(join(dir, 'sources')).length, 0, 'expired address files are deleted')
  now += 15 * 86_400_000
  assert.equal(again.verdict('yt:aaaaaaaaaaa'), undefined, 'checked again after two weeks')
  // A still-valid address survives a restart.
  again.saveSource('0123456789abcdef0123', { expires: now + 3_600_000, info: { url: 'https://x/a' } })
  const third = new RecordingIndex(dir, () => now)
  third.load()
  assert.equal(third.source('0123456789abcdef0123')?.info.url, 'https://x/a')
  assert.ok(third.sourceFile('0123456789abcdef0123')?.endsWith('.json'))
  rmSync(dir, { recursive: true, force: true })
}

async function main() {
  await groups()
  await aging()
  adaptive()
  index()
  console.log('preparation: groups, aging, adaptive workers, recording index OK')
}
void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
