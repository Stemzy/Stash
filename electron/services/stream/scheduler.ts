// The preparation scheduler: runs work by priority, never the same work twice at
// once, and keeps background work out of the way of songs you asked for.
// Pure (no Electron), so it's tested on its own.

export type Priority = 0 | 1 | 2 | 3 | 4 | 5

export class Cancelled extends Error {}

interface Job<T = unknown> {
  key: string
  ref: string
  priority: Priority
  order: number
  state: 'queued' | 'running'
  promise: Promise<T>
  start: () => void
  cancel: (why: Error) => void
}

export interface SchedulerOptions {
  /** Background jobs (P2–P5) at once. */
  background: number
  /** Foreground jobs (P0–P1) at once. */
  foreground: number
  /** Is background work allowed at all right now (e.g. Smart preparation on)? */
  enabled?: () => boolean
  /** A running P0 job that no longer needs background held back (e.g. its audio is already arriving). */
  released?: (key: string) => boolean
}

export class Scheduler {
  private jobs = new Map<string, Job>()
  private seq = 0
  /** How many requests joined work that was already queued or running. */
  duplicatesAvoided = 0

  constructor(private opts: SchedulerOptions) {}

  /**
   * Runs `work` for `key` at `priority`, or joins the same work if it's already
   * queued/running (raising its priority if this request is more urgent).
   */
  run<T>(key: string, ref: string, priority: Priority, work: () => Promise<T>): Promise<T> {
    const have = this.jobs.get(key)
    if (have) {
      this.duplicatesAvoided++
      if (priority < have.priority) {
        have.priority = priority
        this.pump()
      }
      return have.promise as Promise<T>
    }
    let start!: () => void
    let cancel!: (e: Error) => void
    const job = { key, ref, priority, order: this.seq++, state: 'queued' } as Job<T>
    job.promise = new Promise<T>((resolve, reject) => {
      cancel = (e) => {
        this.jobs.delete(key)
        reject(e)
      }
      start = () => {
        job.state = 'running'
        Promise.resolve()
          .then(work)
          .then(resolve, reject)
          .finally(() => {
            this.jobs.delete(key)
            this.pump()
          })
      }
    })
    job.promise.catch(() => undefined)
    job.start = start
    job.cancel = cancel
    this.jobs.set(key, job as Job)
    this.pump()
    return job.promise
  }

  /** Starts whatever may start now. Call again when conditions change. */
  pump(): void {
    const all = [...this.jobs.values()]
    const running = all.filter((j) => j.state === 'running')
    let fg = running.filter((j) => j.priority <= 1).length
    let bg = running.length - fg
    const queued = all.filter((j) => j.state === 'queued').sort((a, b) => a.priority - b.priority || a.order - b.order)
    // While a song you asked for is still loading, everything else waits (even the next song).
    const holdBackground =
      queued.some((j) => j.priority === 0) || running.some((j) => j.priority === 0 && !(this.opts.released?.(j.key) ?? false))
    for (const j of queued) {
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
        j.start()
      }
    }
  }

  /** Drops queued background work (P3+) for songs not in `keep`. Running and foreground work is never touched. */
  cancelBackground(keep: Set<string>): number {
    let n = 0
    for (const j of [...this.jobs.values()])
      if (j.state === 'queued' && j.priority >= 3 && !keep.has(j.ref)) {
        j.cancel(new Cancelled('not needed'))
        n++
      }
    return n
  }

  has(key: string): boolean {
    return this.jobs.has(key)
  }

  snapshot(): { key: string; priority: Priority; state: 'queued' | 'running' }[] {
    return [...this.jobs.values()].map((j) => ({ key: j.key, priority: j.priority, state: j.state }))
  }
}
