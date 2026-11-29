/** Preparation priority: 0 = the song you clicked … 5 = idle validation. */
export type PrepPriority = 0 | 1 | 2 | 3 | 4 | 5

/**
 * How ready a streamed song is to play.
 *   idle         nothing done yet this session
 *   working      being looked up / fetched
 *   ready        looked up and validated: plays as soon as the audio arrives
 *   cached       audio is here (buffer or cache): plays at once
 *   temporary    failed for now (network, rate limit): will be retried
 *   unavailable  won't play (age-restricted, removed, blocked…)
 */
export type ReadyState = 'idle' | 'working' | 'ready' | 'cached' | 'temporary' | 'unavailable'

export interface StreamStatus {
  ref: string
  state: ReadyState
  problem?: import('../stream').StreamProblem
}

export interface PlaybackStats {
  requests: number
  cacheHits: number
  bufferHits: number
  direct: number
  filled: number
  lookups: number
  lookupMedianMs: number | null
  buffersStarted: number
  duplicatesAvoided: number
  failures: number
  firstByteMedianMs: number | null
  firstByteP95Ms: number | null
  processes: number
}

export interface CacheUsage {
  bytes: number
  songs: number
  limitBytes: number
  persistentSongs: number
}
