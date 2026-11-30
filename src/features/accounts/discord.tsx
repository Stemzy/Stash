import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { DiscordStatus } from '@shared/types/discord'
import { api } from '@/shared/api'
import { cn } from '@/shared/lib/format'
import { Button } from '@/shared/ui/Button'
import { Switch } from '@/shared/ui/Switch'
import { settingsStore, updateSettings, useSettings } from '@/entities/settings/model'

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
  const [id, setId] = useState(discord.clientId)
  const valid = /^\d{17,20}$/.test(id)
  const st = STATUS[status.state]
  const set = (patch: Partial<typeof discord>) => updateSettings({ discord: { ...settingsStore.get().discord, ...patch } })

  return (
    <div className="flex flex-col gap-3">
      {discord.clientId ? (
        <div className="flex items-center gap-3 rounded-md border border-ink/[0.08] bg-ink/[0.03] px-3.5 py-3">
          <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full" style={{ background: `${BLURPLE}22` }}>
            <span
              className={cn('size-2.5 rounded-full', st.tone === 'off' && 'opacity-40')}
              style={{ background: st.tone === 'bad' ? 'var(--color-danger, #e5484d)' : st.tone === 'wait' ? '#d4a72c' : BLURPLE, boxShadow: st.tone === 'ok' ? `0 0 10px ${BLURPLE}` : undefined }}
            />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-body font-medium">
              {status.state === 'connected' ? `Connected${status.user ? ` as ${status.user}` : ''}` : discord.enabled ? st.text : 'Paused'}
            </p>
            <p className="text-label text-fg-2">Shows “Listening to Stash” with the song, cover and progress while music plays. Hidden when paused.</p>
          </div>
          <Switch ariaLabel="Show what you’re listening to on Discord" checked={discord.enabled} onChange={(enabled) => set({ enabled })} />
        </div>
      ) : (
        <ol className="flex flex-col gap-2.5 text-label text-fg-2">
          <Step n={1}>
            Open the{' '}
            <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-fg underline decoration-ink/30 underline-offset-2 hover:decoration-accent">
              Discord Developer Portal
              <ExternalLink size={11} strokeWidth={2} />
            </a>{' '}
            and choose <span className="text-fg">New Application</span>. Name it <span className="text-fg">Stash</span>: that name is what your friends see (“Listening to Stash”).
          </Step>
          <Step n={2}>
            Under <span className="text-fg">General Information</span>, set the <span className="text-fg">App Icon</span> to Stash’s icon (<code className="font-mono text-fg">build\icon.png</code> in your Stash folder) and save.
          </Step>
          <Step n={3}>
            Copy the <span className="text-fg">Application ID</span> from the same page and paste it below.
          </Step>
        </ol>
      )}

      <div className="flex items-center gap-2">
        <input
          value={id}
          onChange={(e) => setId(e.target.value.replace(/\D/g, '').slice(0, 20))}
          placeholder="Application ID"
          aria-label="Discord Application ID"
          spellCheck={false}
          inputMode="numeric"
          className="tabular h-8 min-w-0 flex-1 rounded-sm border border-ink/[0.1] bg-ink/[0.04] px-2.5 font-mono text-label outline-none transition-[border-color,box-shadow] duration-150 placeholder:font-sans placeholder:text-fg-3 hover:border-ink/[0.16] focus:border-accent/55 focus:focus-halo"
        />
        {discord.clientId && id === discord.clientId ? (
          <Button
            variant="ghost"
            onClick={() => {
              setId('')
              set({ clientId: '' })
            }}
          >
            Remove
          </Button>
        ) : (
          <Button variant="primary" disabled={!valid} onClick={() => set({ clientId: id, enabled: true })}>
            Save
          </Button>
        )}
      </div>
      {status.state === 'bad-id' && <p className="text-label text-fg-2">Check the number: it’s the Application ID on the app’s General Information page.</p>}
      {discord.clientId && (
        <p className="text-meta text-fg-3">If Discord also shows “Playing Stash”, remove Stash under Discord Settings → Registered Games.</p>
      )}
    </div>
  )
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span className="tabular flex size-5 shrink-0 items-center justify-center rounded-full bg-ink/[0.07] text-meta font-semibold text-fg">{n}</span>
      <span className="min-w-0 pt-px">{children}</span>
    </li>
  )
}
