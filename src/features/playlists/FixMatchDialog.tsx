import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Link2, Loader2, RefreshCw, Search, X } from 'lucide-react'
import { PROBLEM_SHORT, trackRefFromLink } from '@shared/stream'
import { api } from '@/shared/api'
import { createStore, useStore } from '@/shared/lib/store'
import { cn } from '@/shared/lib/format'
import { t } from '@/shared/lib/motion'
import { IconButton } from '@/shared/ui/Button'
import { notify } from '@/shared/ui/toast'
import { playlists, type PlaylistTrack } from './model'

// "Fix" for one song in a playlist: check it again, find another upload, or
// link the right one yourself (kept across restarts, never switched for you).

const store = createStore<PlaylistTrack | null>(null)
export const fixMatch = { open: (t: PlaylistTrack) => store.set(t), close: () => store.set(null) }

export function FixMatchDialog() {
  const track = useStore(store)
  return <AnimatePresence>{track && <Dialog key={track.ref} track={track} />}</AnimatePresence>
}

function Dialog({ track }: { track: PlaylistTrack }) {
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState<'' | 'find' | 'link'>('')
  const [error, setError] = useState('')
  const linked = link.trim() ? trackRefFromLink(link) : null
  const why = track.check?.ok === false && track.check.why ? PROBLEM_SHORT[track.check.why] : track.unmatched ? 'Not found on YouTube' : null

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && fixMatch.close()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  /** Puts a new upload in place of this song everywhere it appears. */
  const swap = (patch: Partial<PlaylistTrack> & { ref: string }) => {
    playlists.patchByRef(new Map([[track.ref, (x: PlaylistTrack) => ({ ...x, ...patch, unmatched: undefined, check: undefined })]]))
    void api.stream.prepare([patch.ref], 2)
  }

  const retry = () => {
    playlists.patchByRef(new Map([[track.ref, (x: PlaylistTrack) => ({ ...x, check: undefined, unmatched: undefined })]]))
    if (!track.ref.startsWith('sp:')) void api.stream.prepare([track.ref], 2)
    fixMatch.close()
    notify({ tone: 'info', title: 'Checking again…', body: track.title })
  }

  const findAnother = async () => {
    setBusy('find')
    setError('')
    const exclude = [track.ref, ...(track.alts ?? [])].filter((r) => r.startsWith('yt:'))
    const r = await api.stream.match({ title: track.title, artist: track.artist, durationSec: track.durationSec }, exclude)
    setBusy('')
    if (!r.ok) return setError('Couldn’t search YouTube right now. Try again in a moment.')
    if (!r.match) return setError('No other good match was found. You can paste a link to the right song below.')
    swap({ ref: r.match.ref, alts: r.match.alts, origin: track.origin ?? (track.ref.startsWith('sp:') ? track.ref : undefined), artworkUrl: track.artworkUrl ?? r.match.artworkUrl, manual: undefined })
    fixMatch.close()
    notify({ tone: 'success', title: 'Switched to another version', body: track.title })
  }

  const useLink = () => {
    if (!linked) return
    swap({ ref: linked, alts: undefined, manual: true, origin: track.origin ?? (track.ref.startsWith('sp:') ? track.ref : undefined) })
    fixMatch.close()
    notify({ tone: 'success', title: 'Linked', body: `${track.title} now plays from your link.` })
  }

  return (
    <motion.div
      className="glass-scrim fixed inset-0 z-[66] flex items-center justify-center p-6"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.16 } }}
      transition={t.panel}
      onMouseDown={(e) => e.target === e.currentTarget && fixMatch.close()}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={`Fix ${track.title}`}
        initial={{ opacity: 0, y: 8, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 4, scale: 0.99, transition: { duration: 0.14 } }}
        transition={t.panel}
        className="glass-panel w-full max-w-[440px] rounded-[18px] p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-[18px] font-semibold leading-6 tracking-[-0.01em]">{track.title}</h2>
            <p className="mt-1 truncate text-label text-fg-2">
              {track.artist}
              {why ? ` · ${why}` : ''}
            </p>
          </div>
          <IconButton label="Close" onClick={fixMatch.close}>
            <X size={16} strokeWidth={1.75} />
          </IconButton>
        </div>

        <div className="mt-4 flex flex-col gap-1.5">
          <Option icon={<RefreshCw size={15} strokeWidth={1.75} />} title="Check again" body="Problems like a bad connection can clear up by themselves." onClick={retry} />
          <Option
            icon={busy === 'find' ? <Loader2 size={15} strokeWidth={2} className="animate-spin" /> : <Search size={15} strokeWidth={1.75} />}
            title="Find another version"
            body="Search YouTube again, skipping the uploads already tried."
            onClick={() => void findAnother()}
            disabled={!!busy}
          />
        </div>

        <p className="small-caps mb-1.5 mt-4 text-fg-3">Use a link</p>
        <label
          className={cn(
            'flex h-10 items-center gap-2 rounded-[10px] border bg-ink/[0.05] px-3 transition-[border-color,box-shadow] duration-150',
            link.trim() && !linked ? 'border-danger/50' : 'border-transparent focus-within:border-accent/50 focus-within:focus-halo'
          )}
        >
          <Link2 size={14} strokeWidth={1.75} className="shrink-0 text-fg-3" />
          <input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && useLink()}
            placeholder="Paste a YouTube or SoundCloud song link"
            aria-label="Song link"
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-fg-3"
          />
          <button
            onClick={useLink}
            disabled={!linked}
            className="h-7 shrink-0 rounded-[7px] bg-fg px-2.5 text-label font-semibold text-[var(--color-base)] transition-opacity duration-150 disabled:opacity-30"
          >
            Use
          </button>
        </label>
        <p className="mt-1.5 text-meta text-fg-3">{link.trim() && !linked ? 'That isn’t a link to a single song.' : 'Your link is kept and never swapped out automatically.'}</p>

        <AnimatePresence>
          {error && (
            <motion.p initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={t.base} className="mt-3 overflow-hidden text-label text-danger">
              {error}
            </motion.p>
          )}
        </AnimatePresence>
      </motion.div>
    </motion.div>
  )
}

function Option({ icon, title, body, onClick, disabled }: { icon: React.ReactNode; title: string; body: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} className="flex items-start gap-3 rounded-[10px] px-3 py-2.5 text-left transition-colors duration-100 hover:bg-ink/[0.06] disabled:opacity-60">
      <span className="mt-0.5 text-fg-2">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium">{title}</span>
        <span className="block text-label text-fg-2">{body}</span>
      </span>
    </button>
  )
}
