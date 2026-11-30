// How many background preparation workers to run. Pure (no Electron), tested on its own.
//
// Starts low and adds a worker only while that measurably helps: after each
// window of finished songs it compares throughput (songs per minute) with the
// level below. No real gain → back down, and that level is the ceiling for a
// while. Problems always win over speed:
//   rate limit / "confirm you're not a bot"  → minimum workers and a pause (1 min, doubling to 10)
//   playback stalled (rebuffering)           → one fewer, no increases for a minute
//   CPU nearly full                          → one fewer
//   many failures                            → one fewer
// Nothing here tries to get around a site's limits: it only ever slows down for them.

export type PrepMode = 'efficiency' | 'balanced' | 'performance'

export const MODE_RANGE: Record<PrepMode, { min: number; start: number; max: number }> = {
  efficiency: { min: 1, start: 1, max: 2 },
  balanced: { min: 2, start: 2, max: 4 },
  performance: { min: 2, start: 3, max: 6 }
}

export interface AdaptiveEvent {
  at: number
  slots: number
  why: string
}

export class Adaptive {
  slots: number
  private mode: PrepMode = 'balanced'
  private adaptive = true
  private windowStart: number
  private windowDone = 0
  private windowFailed = 0
  private levels = new Map<number, number>() // workers → songs per minute measured
  private ceiling = Infinity
  private ceilingUntil = 0
  private holdUntil = 0
  private cooldown = 0
  /** Background work waits until then (after a rate limit). */
  pausedUntil = 0
  events: AdaptiveEvent[] = []

  constructor(private now: () => number = Date.now) {
    this.slots = MODE_RANGE.balanced.start
    this.windowStart = now()
  }

  get range() {
    return MODE_RANGE[this.mode]
  }

  configure(mode: PrepMode, adaptive: boolean): void {
    if (mode === this.mode && adaptive === this.adaptive) return
    this.mode = mode
    this.adaptive = adaptive
    this.levels.clear()
    this.ceiling = Infinity
    this.set(adaptive ? MODE_RANGE[mode].start : MODE_RANGE[mode].max, `mode ${mode}${adaptive ? '' : ' (fixed)'}`)
  }

  private set(n: number, why: string): void {
    const r = this.range
    const next = Math.max(r.min, Math.min(r.max, n))
    this.resetWindow()
    if (next === this.slots && !why.startsWith('mode')) return
    this.slots = next
    this.events.push({ at: this.now(), slots: next, why })
    if (this.events.length > 30) this.events.shift()
  }

  private resetWindow(): void {
    this.windowStart = this.now()
    this.windowDone = 0
    this.windowFailed = 0
  }

  /** A background song finished (or failed). */
  record(ok: boolean, rateLimited = false): void {
    const now = this.now()
    if (rateLimited) {
      this.cooldown = Math.min(10 * 60_000, this.cooldown ? this.cooldown * 2 : 60_000)
      this.pausedUntil = now + this.cooldown
      this.set(this.range.min, `rate limited: pause ${Math.round(this.cooldown / 1000)} s`)
      return
    }
    this.windowDone++
    if (!ok) this.windowFailed++
    if (!this.adaptive) return
    const elapsed = now - this.windowStart
    if (this.windowDone < Math.max(4, this.slots * 2) || elapsed < 10_000) return

    const failRate = this.windowFailed / this.windowDone
    const perMin = (this.windowDone / elapsed) * 60_000
    // A clean window after a rate limit: the next pause (if any) starts shorter again.
    if (failRate === 0) this.cooldown = Math.floor(this.cooldown / 2)
    if (failRate > 0.25) {
      this.holdUntil = now + 60_000
      this.set(this.slots - 1, `${Math.round(failRate * 100)}% failed`)
      return
    }
    this.levels.set(this.slots, perMin)
    const below = this.levels.get(this.slots - 1)
    if (below !== undefined && perMin < below * 1.1) {
      // The extra worker didn't help: go back and don't try again for a while.
      this.ceiling = this.slots - 1
      this.ceilingUntil = now + 5 * 60_000
      this.set(this.slots - 1, `no gain at ${this.slots} (${perMin.toFixed(0)} vs ${below.toFixed(0)}/min)`)
      return
    }
    const cap = now < this.ceilingUntil ? this.ceiling : Infinity
    if (now >= this.holdUntil && this.slots < this.range.max && this.slots < cap) {
      this.set(this.slots + 1, `trying ${this.slots + 1} (${perMin.toFixed(0)}/min)`)
      return
    }
    this.resetWindow()
  }

  /** Playback stalled while background work ran. */
  rebuffer(): void {
    this.holdUntil = this.now() + 60_000
    this.levels.clear()
    this.set(this.slots - 1, 'playback stalled')
  }

  /** Share of all CPU cores busy (0–1), sampled every few seconds. */
  cpu(busy: number): void {
    if (busy > 0.9 && this.slots > this.range.min) {
      this.holdUntil = this.now() + 30_000
      this.set(this.slots - 1, `CPU ${Math.round(busy * 100)}%`)
    }
  }

  /** A fixed number of workers (benchmarks), outside the mode's range. */
  force(n: number): void {
    this.adaptive = false
    this.slots = Math.max(1, Math.round(n))
    this.events.push({ at: this.now(), slots: this.slots, why: 'fixed' })
  }

  get isAdaptive(): boolean {
    return this.adaptive
  }

  get currentMode(): PrepMode {
    return this.mode
  }

  /** Workers allowed right now (0 while paused after a rate limit). */
  allowed(): number {
    return this.now() < this.pausedUntil ? 0 : this.slots
  }
}
