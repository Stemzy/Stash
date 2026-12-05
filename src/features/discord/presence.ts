import { cleanArtist, cleanTitle } from '@shared/lyrics'
import { discordAppId } from '@shared/discord'
import { api } from '@/shared/api'
import { settingsStore } from '@/entities/settings/model'
import { playerStore } from '@/features/player/model'

// Keeps Discord's "Listening to Stash" card in step with the player: shown while a
// song plays, gone when it's paused or stopped (and for videos). Sent again only
// when something a friend would see changes: another song, or a seek (the bar).

let sentId = ''
let sentStart = 0
let configured = ''

function sync(): void {
  const { discord: d } = settingsStore.get()
  // Stash's own Discord app unless you've set another: on as soon as Stash opens.
  const discord = { enabled: d.enabled, clientId: discordAppId() }
  const cfg = `${discord.enabled}|${discord.clientId}`
  if (cfg !== configured) {
    configured = cfg
    sentId = ''
    void api.discord.configure(discord)
  }
  const { current, playing, time, duration } = playerStore.get()
  if (!discord.enabled || !discord.clientId || !current || current.kind !== 'audio' || !playing) {
    if (sentId !== 'none') {
      sentId = 'none'
      void api.discord.setPresence(null)
    }
    return
  }
  const startedAt = Date.now() - time * 1000
  if (sentId === current.id && Math.abs(startedAt - sentStart) < 2500) return
  sentId = current.id
  sentStart = startedAt
  const art = current.thumbnailUrl && /^https:\/\//.test(current.thumbnailUrl) ? current.thumbnailUrl : undefined
  void api.discord.setPresence({
    title: cleanTitle(current.title) || current.title,
    artist: current.creator ? cleanArtist(current.creator) : undefined,
    artworkUrl: art,
    startedAt,
    durationSec: duration > 0 ? duration : current.durationSec
  })
}

/** Starts following the player (once, at startup). */
export function startDiscordPresence(): void {
  playerStore.subscribe(sync)
  settingsStore.subscribe(sync)
  sync()
}
