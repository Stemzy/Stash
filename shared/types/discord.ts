/** What Stash shows on Discord while music plays ("Listening to Stash"). */
export interface DiscordPresence {
  title: string
  artist?: string
  album?: string
  /** A public https image (the cover). Without one, Discord shows the app's icon. */
  artworkUrl?: string
  /** When the song started (ms since 1970): with the length, Discord draws the progress bar. */
  startedAt?: number
  durationSec?: number
}

export type DiscordStatus =
  | { state: 'off' }
  | { state: 'connecting' }
  | { state: 'connected'; user?: string }
  /** Discord isn't running (Stash keeps checking). */
  | { state: 'no-discord' }
  /** Discord doesn't know that Application ID. */
  | { state: 'bad-id' }
