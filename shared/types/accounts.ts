export interface SpotifyStatus {
  /** The Client ID saved from the user's Spotify developer app (not secret). */
  clientId: string | null
  connected: boolean
  /** Display name of the signed-in Spotify account. */
  user: string | null
  /** A browser sign-in is waiting for the user. */
  signingIn: boolean
  /** The Redirect URI the user must add to their Spotify app. */
  redirectUri: string
}

export interface SpotifyPlaylistSummary {
  id: string
  name: string
  coverUrl?: string
  total?: number
  /** Owned or collaborative: Spotify lets apps read every song of these. */
  full: boolean
}
