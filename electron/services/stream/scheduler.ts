// The preparation scheduler: runs work by priority, never the same work twice at
// once, and keeps background work out of the way of songs you asked for.
// Pure (no Electron), so it's tested on its own.
//
// Background jobs can be "grouped": several songs of the same kind are handed to
// one worker together (one yt-dlp process for five lookups instead of five
// processes). A group counts as one background slot.

export type Priority = 0 | 1 | 2 | 3 | 4 | 5 | 6

export class Cancelled extends Error {}

type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown }

interface Batch {
  id: number
  jobs: Job[]
  controller: AbortController
}

interface Job<T = unknown> {
  key: string
  ref: string
  priority: Priority
  order: number
  queuedAt: number
  state: 'queued' | 'running'
  group?: string
  batch?: Batch
  /** Still wanted (cleared when the playlist it was for is closed). */
  wanted: boolean
  settled: boolean
  promise: Promise<T>
  start: () => void
  settle: (o: Outcome) => void
  cancel: (why: Error) => void
}

export interface Group {
  /** Most jobs to hand to one worker. */
  size: () => number
  /** Does the work for these refs; calls `done` for each as soon as it's known. */
  exec: (refs: string[], done: (ref: string, outcome: Outcome) => void, signal: AbortSignal) => Promise<void>
}

export interface SchedulerOptions {
  /** Background workers (P2–P6) at once. Can be changed later (setBackground). */
  background: number
  /** Foreground jobs (P0–P1) at once. */
  foreground: number
  /** Is background work allowed at all right now (Smart preparation on, not paused…)? */
  enabled?: () => boolean
  /** A running P0 job that no longer needs background held back (e.g. its audio is already arriving). */
  released?: (key: string) => boolean
  /** Waiting this long moves a queued background job up one level (down to P3), so nothing starves. */
  agingMs?: number
  now?: () => number
}

export class Scheduler {
  private jobs = new Map<string, Job>()
  private groups = new Map<string, Group>()
  private seq = 0
  private batchSeq = 0
  /** How many requests joined work that was already queued or running. */
  duplicatesAvoided = 0
  completed = 0

  constructor(private opts: SchedulerOptions) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  defineGroup(name: string, g: Group): void {
    this.groups.set(name, g)
  }

  setBackground(n: number): void {
    if (n !== this.opts.background) {
      this.opts.background = Math.max(0, n)
      this.soon()
    }
  }

  private pumpQueued = false
  /** Starts work at the end of this turn, so requests made together (a whole playlist) can be grouped. */
  private soon(): void {
    if (this.pumpQueued) return
    this.pumpQueued = true
    queueMicrotask(() => {
      this.pumpQueued = false
      this.pump()
    })
  }

  get background(): number {
    return this.opts.background
  }

  /**
   * Runs `work` for `key` at `priority`, or joins the same work if it's already
   * queued/running (raising its priority if this request is more urgent).
   * With a `group`, background runs may be handed to the group's worker instead.
   */
  run<T>(key: string, ref: string, priority: Priority, work: () => Promise<T>, group?: string): Promise<T> {
    const have = this.jobs.get(key)
    if (have) {
      this.duplicatesAvoided++
      have.wanted = true
      if (priority < have.priority) {
        have.priority = priority
        this.soon()
      }
      return have.promise as Promise<T>
    }
    const job = { key, ref, priority, order: this.seq++, queuedAt: this.now(), state: 'queued', group, wanted: true, settled: false } as Job<T>
    job.promise = new Promise<T>((resolve, reject) => {
      job.settle = (o) => {
        if (job.settled) return
        job.settled = true
        if (this.jobs.get(key) === job) this.jobs.delete(key)
        if (o.ok) {
          this.completed++
          resolve(o.value as T)
        } else reject(o.error)
      }
      job.cancel = (e) => job.settle({ ok: false, error: e })
      job.start = () => {
        job.state = 'running'
        Promise.resolve()
          .then(work)
          .then(
            (value) => job.settle({ ok: true, value }),
            (error) => job.settle({ ok: false, error })
          )
          .finally(() => this.pump())
      }
    })
    job.promise.catch(() => undefined)
    this.jobs.set(key, job as Job)
    this.soon()
    return job.promise
  }

  private effective(j: Job): number {
    if (j.priority < 3 || !this.opts.agingMs) return j.priority
    return Math.max(3, j.priority - Math.floor((this.now() - j.queuedAt) / this.opts.agingMs))
  }

  /** Starts whatever may start now. Call again when conditions change. */
  pump(): void {
    const all = [...this.jobs.values()]
    const running = all.filter((j) => j.state === 'running')
    let fg = running.filter((j) => j.priority <= 1 && !j.batch).length
    let bg = this.backgroundRunning(running)
    const queued = all.filter((j) => j.state === 'queued').sort((a, b) => this.effective(a) - this.effective(b) || a.order - b.order)
    // While a song you asked for is still loading, everything else waits (even the next song).
    const holdBackground =
      queued.some((j) => j.priority === 0) || running.some((j) => j.priority === 0 && !j.batch && !(this.opts.released?.(j.key) ?? false))
    const taken = new Set<Job>()
    for (const j of queued) {
      if (taken.has(j)) continue
      if (j.priority === 0) {
        // The song you clicked never waits for a slot.
        fg++
        j.start()
      } else if (j.priority === 1) {
        if (!holdBackground && fg < this.opts.foreground) {
          fg++
          j.start()
        }
      } else if (!holdBackground && bg < this.opts.background && (this.opts.enabled?.() ?? true)) {
        bg++
        const g = j.group ? this.groups.get(j.group) : undefined
        if (!g) {
          j.start()
          continue
        }
        const size = Math.max(1, g.size())
        const members = [j, ...queued.filter((x) => x !== j && !taken.has(x) && x.state === 'queued' && x.group === j.group && x.priority >= 2).slice(0, size - 1)]
        for (const m of members) taken.add(m)
        this.startBatch(g, members)
      }
    }
  }

  private backgroundRunning(running: Job[]): number {
    const batches = new Set<number>()
    let n = 0
    for (const j of running) {
      if (j.batch) batches.add(j.batch.id)
      else if (j.priority >= 2) n++
    }
    return n + batches.size
  }

  private startBatch(g: Group, members: Job[]): void {
    const batch: Batch = { id: this.batchSeq++, jobs: members, controller: new AbortController() }
    for (const m of members) {
      m.state = 'running'
      m.batch = batch
    }
    const byRef = new Map(members.map((m) => [m.ref, m]))
    Promise.resolve()
      .then(() => g.exec(members.map((m) => m.ref), (ref, o) => byRef.get(ref)?.settle(o), batch.controller.signal))
      .catch(() => undefined)
      .finally(() => {
        // Anything the worker didn't answer for fails (the caller may try again on its own).
        for (const m of members) if (!m.settled) m.settle({ ok: false, error: batch.controller.signal.aborted ? new Cancelled('not needed') : new Error('no answer') })
        this.pump()
      })
  }

  /** Is this job being handled inside a group worker (so a single, faster run may be worth it)? */
  inBatch(key: string): boolean {
    return !!this.jobs.get(key)?.batch
  }

  /**
   * Drops background work (P3+) for songs not in `keep`: queued jobs at once; a
   * running group worker is stopped once nothing it's still doing is wanted.
   * Foreground work is never touched.
   */
  cancelBackground(keep: Set<string>): number {
    let n = 0
    const batches = new Set<Batch>()
    for (const j of [...this.jobs.values()]) {
      if (j.priority < 3 || keep.has(j.ref)) continue
      if (j.state === 'queued') {
        j.cancel(new Cancelled('not needed'))
        n++
      } else if (j.batch) {
        j.wanted = false
        batches.add(j.batch)
      }
    }
    for (const b of batches) if (b.jobs.every((j) => j.settled || !j.wanted)) b.controller.abort()
    return n
  }

  /** Stops everything (on quit): queued jobs are dropped, group workers are stopped. */
  stopAll(): void {
    for (const j of [...this.jobs.values()]) {
      if (j.state === 'queued') j.cancel(new Cancelled('closing'))
      else j.batch?.controller.abort()
    }
  }

  has(key: string): boolean {
    return this.jobs.has(key)
  }

  /** Priority of queued/running work for this key, if any. */
  priorityOf(key: string): Priority | undefined {
    return this.jobs.get(key)?.priority
  }

  counts(): { running: number; queued: number; workers: number } {
    const all = [...this.jobs.values()]
    const running = all.filter((j) => j.state === 'running')
    return { running: running.length, queued: all.length - running.length, workers: this.backgroundRunning(running) + running.filter((j) => j.priority <= 1 && !j.batch).length }
  }

  snapshot(): { key: string; priority: Priority; state: 'queued' | 'running' }[] {
    return [...this.jobs.values()].map((j) => ({ key: j.key, priority: j.priority, state: j.state }))
  }
}
