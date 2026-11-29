// Preparation scheduler: priorities, no duplicate work, promotion, background limits, cancellation.
import assert from 'node:assert/strict'
import { Cancelled, Scheduler } from '../../electron/services/stream/scheduler'

const tick = () => new Promise((r) => setTimeout(r, 0))
/** A job that finishes when we say so, and records that it started. */
function gate() {
  let open!: () => void
  const p = new Promise<void>((r) => (open = r))
  return { p, open }
}

async function main() {
  // 1. Same work requested twice → one run, both get the result; the second raises priority.
  {
    const s = new Scheduler({ background: 1, foreground: 3 })
    let runs = 0
    const g = gate()
    const blocker = gate()
    void s.run('lookup:a', 'a', 4, async () => blocker.p) // takes the only background slot
    const first = s.run('lookup:b', 'b', 4, async () => {
      runs++
      await g.p
      return 'B'
    })
    await tick()
    assert.equal(s.snapshot().find((j) => j.key === 'lookup:b')?.state, 'queued', 'waits for a background slot')
    const clicked = s.run('lookup:b', 'b', 0, async () => {
      runs++
      return 'other'
    })
    await tick()
    assert.equal(s.snapshot().find((j) => j.key === 'lookup:b')?.state, 'running', 'promoted to the foreground, starts at once')
    g.open()
    assert.equal(await first, 'B')
    assert.equal(await clicked, 'B', 'the click shares the same result')
    assert.equal(runs, 1, 'never run twice')
    assert.equal(s.duplicatesAvoided, 1)
    blocker.open()
  }

  // 2. Background never exceeds its limit, and runs in priority order.
  {
    const s = new Scheduler({ background: 2, foreground: 3 })
    const order: string[] = []
    let live = 0
    let peak = 0
    const job = (name: string) => async () => {
      order.push(name)
      live++
      peak = Math.max(peak, live)
      await new Promise((r) => setTimeout(r, 5))
      live--
    }
    await Promise.all([s.run('x5', 'x5', 5, job('p5')), s.run('x4a', 'x4a', 4, job('p4a')), s.run('x4b', 'x4b', 4, job('p4b')), s.run('x2', 'x2', 2, job('p2')), s.run('x3', 'x3', 3, job('p3'))])
    assert.equal(peak, 2, 'at most two background jobs at once')
    // The first two fill the free slots straight away; after that, the most urgent go first.
    assert.deepEqual(order.slice(2), ['p2', 'p3', 'p4b'])
  }

  // 3. A clicked song holds background work back until its audio is arriving.
  {
    let released = false
    const s = new Scheduler({ background: 2, foreground: 3, released: () => released })
    const g = gate()
    void s.run('buffer:c', 'c', 0, async () => g.p)
    let bgStarted = false
    void s.run('lookup:d', 'd', 4, async () => {
      bgStarted = true
    })
    await tick()
    assert.equal(bgStarted, false, 'background waits while the clicked song loads')
    released = true
    s.pump()
    await tick()
    assert.equal(bgStarted, true, 'and resumes once its audio is arriving')
    g.open()
  }

  // 4. Changing playlists drops queued background work for other songs, never running or foreground work.
  {
    const s = new Scheduler({ background: 1, foreground: 3 })
    const g = gate()
    void s.run('lookup:run', 'run', 4, async () => g.p)
    const old = s.run('lookup:old', 'old', 4, async () => 'old')
    const next = s.run('lookup:next', 'next', 1, async () => 'next')
    const keep = s.run('lookup:keep', 'keep', 4, async () => 'keep')
    await tick()
    assert.equal(s.cancelBackground(new Set(['keep'])), 1)
    await assert.rejects(old, Cancelled)
    assert.equal(await next, 'next', 'foreground work is untouched')
    assert.equal(s.has('lookup:run'), true, 'running work is untouched')
    g.open()
    assert.equal(await keep, 'keep')
  }

  // 5. Smart preparation off: background work waits, foreground still runs.
  {
    let on = false
    const s = new Scheduler({ background: 2, foreground: 3, enabled: () => on })
    let bg = false
    void s.run('k1', 'a', 4, async () => {
      bg = true
    })
    assert.equal(await s.run('k2', 'b', 0, async () => 'fg'), 'fg')
    await tick()
    assert.equal(bg, false)
    on = true
    s.pump()
    await tick()
    assert.equal(bg, true)
  }

  // 6. A failing job rejects every consumer and frees its slot.
  {
    const s = new Scheduler({ background: 1, foreground: 1 })
    const a = s.run('f', 'f', 0, async () => {
      throw new Error('boom')
    })
    const b = s.run('f', 'f', 0, async () => 'never')
    await assert.rejects(a, /boom/)
    await assert.rejects(b, /boom/)
    assert.equal(await s.run('f', 'f', 0, async () => 'again'), 'again', 'can be tried again afterwards')
  }

  // 7. The clicked song never waits, even when foreground slots are full; the next song waits for it.
  {
    const s = new Scheduler({ background: 2, foreground: 1 })
    const g = gate()
    void s.run('buffer:next', 'next', 1, async () => g.p) // fills the only foreground slot
    let clicked = false
    const c = gate()
    void s.run('buffer:click', 'click', 0, async () => {
      clicked = true
      await c.p
    })
    await tick()
    assert.equal(clicked, true, 'the click starts at once')
    let next2 = false
    void s.run('buffer:next2', 'next2', 1, async () => {
      next2 = true
    })
    g.open()
    await tick()
    await tick()
    assert.equal(next2, false, 'other foreground work waits while the clicked song loads')
    c.open()
    await new Promise((r) => setTimeout(r, 5))
    assert.equal(next2, true)
  }

  console.log('scheduler: dedupe, promotion, limits, holding back, cancellation OK')
}
void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
