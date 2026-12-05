import { useEffect, useState } from 'react'
import type { DiscordStatus } from '@shared/types/discord'
import { api } from '@/shared/api'
import { cn } from '@/shared/lib/format'
import { Switch } from '@/shared/ui/Switch'
import { settingsStore, updateSettings, useSettings } from '@/entities/settings/model'
import { STASH_DISCORD_APP_ID } from '@shared/discord'

// Settings → Accounts → Discord: "Listening to Stash" on your Discord profile while
// music plays, like Spotify's card (song, artist, cover, progress bar).

const BLURPLE = '#5865F2'

function useDiscordStatus(): DiscordStatus {
  const [s, setS] = useState<DiscordStatus>({ state: 'off' })
  useEffect(() => {
    void api.discord.status().then(setS)
    return api.discord.onStatus(setS)
  }, [])
  return s
}

const STATUS: Record<DiscordStatus['state'], { text: string; tone: 'ok' | 'wait' | 'bad' | 'off' }> = {
  off: { text: 'Off', tone: 'off' },
  connecting: { text: 'Connecting to Discord…', tone: 'wait' },
  connected: { text: 'Connected', tone: 'ok' },
  'no-discord': { text: 'Discord isn’t open on this computer. Stash keeps checking.', tone: 'wait' },
  'bad-id': { text: 'Discord doesn’t recognise that Application ID.', tone: 'bad' }
}

export function DiscordAccount() {
  const { discord } = useSettings()
  const status = useDiscordStatus()
  return <BuiltIn enabled={discord.enabled} status={status} />
}

/** On/off and how it's going (the normal case). */
function BuiltIn({ enabled, status }: { enabled: boolean; status: DiscordStatus }) {
  const st = STATUS[status.state]
  const line = !STASH_DISCORD_APP_ID
    ? 'Not available in this build (no Discord Application ID was set when it was built).'
    : !enabled
    ? 'Off. Your Discord profile won’t show what you play.'
    : status.state === 'connected'
      ? `Connected${status.user ? ` as ${status.user}` : ''}. Shows while music plays, hidden when paused.`
      : st.text
  return (
    <div className="flex items-center gap-3 rounded-md border border-ink/[0.08] bg-ink/[0.03] px-3.5 py-3">
      <StatusDot tone={enabled ? st.tone : 'off'} />
      <p className="min-w-0 flex-1 text-label text-fg-2">{line}</p>
      <Switch
        ariaLabel="Show what you’re listening to on Discord"
        checked={enabled}
        onChange={(on) => updateSettings({ discord: { ...settingsStore.get().discord, enabled: on } })}
      />
    </div>
  )
}

function StatusDot({ tone }: { tone: 'ok' | 'wait' | 'bad' | 'off' }) {
  return (
    <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full" style={{ background: `${BLURPLE}22` }}>
      <span
        className={cn('size-2.5 rounded-full', tone === 'off' && 'opacity-40')}
        style={{ background: tone === 'bad' ? 'var(--color-danger, #e5484d)' : tone === 'wait' ? '#d4a72c' : BLURPLE, boxShadow: tone === 'ok' ? `0 0 10px ${BLURPLE}` : undefined }}
      />
    </span>
  )
}
