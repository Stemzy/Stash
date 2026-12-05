/**
 * Stash's own Discord application (Developer Portal → your "Stash" app → General
 * Information → Application ID). Its name and icon are what friends see:
 * "Listening to Stash". Every built copy of Stash uses it, so presence works as
 * soon as the app opens. It is not stored in the repo: the build fills it in from
 * `.env.local` (see electron.vite.config.ts and .env.example).
 * Empty: no Discord presence in that build.
 */
export const STASH_DISCORD_APP_ID: string = typeof __DISCORD_APP_ID__ === 'string' ? __DISCORD_APP_ID__ : ''

/** The ID in use: always Stash's own. */
export const discordAppId = (): string => STASH_DISCORD_APP_ID
