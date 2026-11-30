/**
 * Preparation priority:
 *   0 the song you clicked   1 playing + next   2 upcoming queue   3 visible / hovered
 *   4 recently played in this playlist   5 the rest of this playlist   6 other playlists
 */
export type PrepPriority = 0 | 1 | 2 | 3 | 4 | 5 | 6

/**
 * How ready a streamed song is to play.
 *   idle         matched, nothing else known yet
 *   checked      played fine the last time it was validated (an earlier session);
 *                its audio address still has to be found, so not ready yet
 *   working      being looked up / fetched
 *   ready        looked up and validated: plays as soon as the audio arrives
 *   cached       audio is here (buffer or cache): plays at once
 *   temporary    failed for now (network, rate limit): will be retried
 *   unavailable  won't play (age-restricted, removed, blocked…)
 */
export type ReadyState = 'idle' | 'checked' | 'working' | 'ready' | 'cached' | 'temporary' | 'unavailable'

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

/** Development diagnostics of the preparation engine (no song names or addresses, only short hashes). */
export interface PrepDiagnostics {
  mode: 'efficiency' | 'balanced' | 'performance'
  adaptive: boolean
  workersAllowed: number
  workersActive: number
  pausedForMs: number
  queued: number
  running: number
  completed: number
  avgPrepMs: number | null
  perMinute: number | null
  songsPerWorker: number
  processes: number
  groups: number
  startupMs: number | null
  duplicatesAvoided: number
  reused: { matchesReused: number; validationsReused: number; sourcesRestored: number; sourcesReused: number; expired: number; writes: number; recordings: number; matches: number; sources: number }
  cacheHitRate: number | null
  rebuffers: number
  recentErrors: { ago: number; song: string; problem: string }[]
  adjustments: { ago: number; workers: number; why: string }[]
}
