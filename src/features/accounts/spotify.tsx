import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Copy, ExternalLink, Loader2, LogOut } from 'lucide-react'
import type { SpotifyStatus } from '@shared/types/accounts'
import { api } from '@/shared/api'
import { createStore, useStore } from '@/shared/lib/store'
import { cn } from '@/shared/lib/format'
import { t } from '@/shared/lib/motion'
import { Button } from '@/shared/ui/Button'
import { notify } from '@/shared/ui/toast'

// Spotify account: status (shared by the sidebar, Settings and the Import tab)
// and the "Connect Spotify" setup.

export const SPOTIFY_GREEN = '#1ed760'

export const spotifyStore = createStore<SpotifyStatus | null>(null)
export const useSpotify = () => useStore(spotifyStore)
export const refreshSpotify = () =>
  api.spotify
    .status()
    .then((s) => spotifyStore.set(s))
    .catch(() => undefined)

/** Settings → Accounts → Spotify. */
export function SpotifyAccount() {
  const s = useSpotify()
  const [clientId, setClientId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    void refreshSpotify()
  }, [])
  useEffect(() => {
    if (s?.clientId && !clientId) setClientId(s.clientId)
  }, [s?.clientId, clientId])

  if (!s) return <div className="h-10" />

  const connect = async () => {
    setBusy(true)
    setError('')
    const r = await api.spotify.connect(clientId)
    setBusy(false)
    if (r.ok) {
      spotifyStore.set(r.status)
      notify({ tone: 'success', title: 'Spotify connected', body: r.status.user ? `Signed in as ${r.status.user}.` : undefined })
    } else {
      setError(r.message)
      void refreshSpotify()
    }
  }

  const copyRedirect = async () => {
    try {
      await navigator.clipboard.writeText(s.redirectUri)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      /* the field can still be selected by hand */
    }
  }

  if (s.connected)
    return (
      <div className="flex items-center gap-3 rounded-md border border-ink/[0.08] bg-ink/[0.03] px-3.5 py-3">
        <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full" style={{ background: `${SPOTIFY_GREEN}22` }}>
          <span className="size-2.5 rounded-full" style={{ background: SPOTIFY_GREEN, boxShadow: `0 0 10px ${SPOTIFY_GREEN}` }} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium">Connected{s.user ? ` as ${s.user}` : ''}</p>
          <p className="text-label text-fg-2">Your own playlists import in full. Other people’s show their first 100 songs.</p>
        </div>
        <Button
          variant="ghost"
          icon={<LogOut size={14} strokeWidth={1.75} />}
          onClick={async () => {
            spotifyStore.set(await api.spotify.disconnect())
            notify({ tone: 'info', title: 'Spotify disconnected' })
          }}
        >
          Disconnect
        </Button>
      </div>
    )

  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col gap-2.5 text-label text-fg-2">
        <Step n={1}>
          Open the{' '}
          <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-fg underline decoration-ink/30 underline-offset-2 hover:decoration-accent">
            Spotify developer dashboard
            <ExternalLink size={11} strokeWidth={2} />
          </a>{' '}
          and choose <span className="text-fg">Create app</span>. Any name works. Tick <span className="text-fg">Web API</span>.
        </Step>
        <Step n={2}>
          Add this as the <span className="text-fg">Redirect URI</span>, then save:
          <span className="mt-1.5 flex items-center gap-2">
            <code className="tabular min-w-0 flex-1 truncate rounded-sm border border-ink/[0.08] bg-ink/[0.04] px-2 py-1 font-mono text-label text-fg">{s.redirectUri}</code>
            <Button size="sm" variant="ghost" icon={copied ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.75} />} onClick={() => void copyRedirect()}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </span>
        </Step>
        <Step n={3}>
          Copy the app’s <span className="text-fg">Client ID</span>, paste it below and press Connect. Your browser opens for you to approve.
        </Step>
      </ol>

      <div className="flex items-center gap-2">
        <input
          value={clientId}
          onChange={(e) => {
            setClientId(e.target.value.trim())
            setError('')
          }}
          placeholder="Client ID"
          aria-label="Spotify Client ID"
          spellCheck={false}
          maxLength={40}
          className="tabular h-8 min-w-0 flex-1 rounded-sm border border-ink/[0.1] bg-ink/[0.04] px-2.5 font-mono text-label outline-none transition-[border-color,box-shadow] duration-150 placeholder:font-sans placeholder:text-fg-3 hover:border-ink/[0.16] focus:border-accent/55 focus:focus-halo"
        />
        {busy ? (
          <Button
            onClick={() => {
              void api.spotify.cancel()
            }}
            icon={<Loader2 size={14} strokeWidth={2} className="animate-spin" />}
          >
            Waiting… Cancel
          </Button>
        ) : (
          <Button variant="primary" disabled={!/^[0-9a-f]{32}$/i.test(clientId)} onClick={() => void connect()}>
            Connect
          </Button>
        )}
      </div>
      <AnimatePresence>
        {(error || busy) && (
          <motion.p initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={t.base} className={cn('overflow-hidden text-label', error ? 'text-danger' : 'text-fg-2')}>
            {error || 'Approve Stash in the browser window that opened. This page updates by itself.'}
          </motion.p>
        )}
      </AnimatePresence>
      <p className="text-meta text-fg-3">Spotify requires Premium for developer apps. Stash only reads your playlists and liked songs; nothing is ever changed on Spotify.</p>
    </div>
  )
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span className="tabular mt-[1px] flex size-[18px] shrink-0 items-center justify-center rounded-full bg-ink/[0.07] text-meta font-semibold text-fg">{n}</span>
      <span className="min-w-0 flex-1 leading-[18px]">{children}</span>
    </li>
  )
}

/** Sidebar row above Settings: shows whether Spotify is connected; opens Settings → Accounts. */
export function SidebarSpotify({ onOpen, active }: { onOpen: () => void; active: boolean }) {
  const s = useSpotify()
  useEffect(() => {
    void refreshSpotify()
  }, [])
  const connected = !!s?.connected
  return (
    <button
      onClick={onOpen}
      title={connected ? `Spotify: ${s?.user ?? 'connected'}` : 'Connect your Spotify account'}
      className={cn('relative flex h-8 items-center gap-2.5 rounded-sm px-2.5 text-body transition-colors duration-150', active ? 'bg-accent/12 text-fg' : 'text-fg-2 hover:bg-ink/[0.04] hover:text-fg')}
    >
      <span className="relative flex size-4 items-center justify-center" aria-hidden>
        <span className="size-3 rounded-full border-[1.5px]" style={{ borderColor: connected ? SPOTIFY_GREEN : 'currentColor', background: connected ? `${SPOTIFY_GREEN}33` : 'transparent' }} />
        {connected && <span className="absolute size-1.5 rounded-full" style={{ background: SPOTIFY_GREEN, boxShadow: `0 0 6px ${SPOTIFY_GREEN}` }} />}
      </span>
      <span className="min-w-0 flex-1 truncate text-left">{connected ? (s?.user ?? 'Spotify') : 'Connect Spotify'}</span>
    </button>
  )
}
