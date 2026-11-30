import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Heart, ListMusic, ListPlus, Plus } from 'lucide-react'
import { cn } from '@/shared/lib/format'
import { createStore, useStore } from '@/shared/lib/store'
import { t } from '@/shared/lib/motion'
import { notify } from '@/shared/ui/toast'
import { mosaicOf, playlists, usePlaylists, type PlaylistTrack } from './model'
import { createPlaylistDialog } from './CreatePlaylistDialog'

/** Which playlist page is open in the Playlists tab: an id, 'liked', or null for the grid. */
export const openPlaylistStore = createStore<string | null>(null)
export const useOpenPlaylist = () => useStore(openPlaylistStore)

// ---- covers -----------------------------------------------------------------

export type SpecialKind = 'liked' | 'device'

const SPECIAL: Record<SpecialKind, { icon: ReactNode; from: string; to: string }> = {
  // Fixed, theme-independent colours, like album art: always the same "cover" for each.
  liked: { icon: <Heart strokeWidth={0} fill="currentColor" />, from: '#5b3fd0', to: '#1d1642' },
  device: { icon: <FolderMusic />, from: '#1f7a6e', to: '#0d2a2a' }
}

function FolderMusic() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.6c.7 0 1.3.3 1.8.8l1.1 1.2h6.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" opacity=".9" />
      <path d="M14.5 9.2v5.3a1.9 1.9 0 1 1-1.2-1.8v-2.6l-2.6.6v3.4a1.9 1.9 0 1 1-1.2-1.8V9.9c0-.3.2-.5.5-.6l3.9-.9c.3-.1.6.2.6.5z" fill="#0d2a2a" />
    </svg>
  )
}

/**
 * Square cover art for a playlist. Special lists get a big icon on a blurred
 * colour field; playlists get a 2×2 mosaic of their covers (one cover fills the
 * square; none shows a music note).
 */
export function PlaylistCover({
  special,
  tracks = [],
  cover,
  className,
  iconSize = '38%'
}: {
  special?: SpecialKind
  tracks?: PlaylistTrack[]
  /** Your own picture: shown instead of the song mosaic. */
  cover?: string
  className?: string
  iconSize?: string
}) {
  if (cover)
    return (
      <span className={cn('relative block overflow-hidden bg-ink/[0.06]', className)} aria-hidden>
        <img src={cover} alt="" className="size-full object-cover" draggable={false} />
      </span>
    )
  if (special) {
    const s = SPECIAL[special]
    return (
      <span className={cn('relative block overflow-hidden', className)} style={{ background: `linear-gradient(145deg, ${s.from}, ${s.to})` }} aria-hidden>
        {/* Soft colour blobs, like a blurred photo behind the icon. */}
        <span className="absolute -left-[20%] -top-[20%] size-[80%] rounded-full opacity-60 blur-2xl" style={{ background: s.from }} />
        <span className="absolute -bottom-[25%] -right-[15%] size-[75%] rounded-full bg-black/40 blur-2xl" />
        <span className="absolute inset-0 flex items-center justify-center text-white/85 drop-shadow-[0_4px_16px_rgb(0_0_0/0.35)]">
          <span style={{ width: iconSize, height: iconSize }} className="[&>svg]:size-full">
            {s.icon}
          </span>
        </span>
      </span>
    )
  }
  const art = mosaicOf(tracks)
  if (art.length === 0)
    return (
      <span className={cn('relative flex items-center justify-center overflow-hidden bg-gradient-to-br from-ink/[0.1] to-ink/[0.03] text-fg-3', className)} aria-hidden>
        <span style={{ width: iconSize, height: iconSize }} className="[&>svg]:size-full">
          <ListMusic strokeWidth={1.25} />
        </span>
      </span>
    )
  if (art.length === 1)
    return (
      <span className={cn('relative block overflow-hidden bg-ink/[0.06]', className)} aria-hidden>
        <img src={art[0]} alt="" className="size-full object-cover" draggable={false} />
      </span>
    )
  // 2–3 covers repeat to fill the grid, so it never has holes.
  const four = [0, 1, 2, 3].map((i) => art[i % art.length]!)
  return (
    <span className={cn('relative grid grid-cols-2 grid-rows-2 overflow-hidden bg-ink/[0.06]', className)} aria-hidden>
      {four.map((src, i) => (
        <img key={i} src={src} alt="" className="size-full object-cover" draggable={false} />
      ))}
    </span>
  )
}

// ---- like -------------------------------------------------------------------

/** Heart that adds/removes a song from Liked Songs. */
export function LikeButton({ track, size = 15, className }: { track: PlaylistTrack; size?: number; className?: string }) {
  const { liked } = usePlaylists()
  const on = liked.some((x) => x.ref === track.ref)
  return (
    <button
      onClick={(e) => {
        e.stopPropagation()
        playlists.toggleLike(track)
      }}
      aria-label={on ? `Remove ${track.title} from Liked Songs` : `Add ${track.title} to Liked Songs`}
      aria-pressed={on}
      title={on ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-full transition-[color,background-color,transform] duration-150 hover:bg-ink/[0.07] active:scale-[0.88]',
        on ? 'text-accent' : 'text-fg-2 hover:text-fg',
        className
      )}
    >
      <motion.span key={on ? 'on' : 'off'} initial={on ? { scale: 0.6 } : false} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 520, damping: 16 }} className="flex">
        <Heart size={size} strokeWidth={1.75} fill={on ? 'currentColor' : 'none'} />
      </motion.span>
    </button>
  )
}

// ---- add to playlist --------------------------------------------------------

/** "Add to playlist" button with a small menu of your playlists (plus New playlist). */
export function AddToPlaylistButton({ tracks, label = 'Add to playlist', className }: { tracks: PlaylistTrack[]; label?: string; className?: string }) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={btn}
        data-open={open || undefined}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((o) => !o)
        }}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-full text-fg-2 transition-[color,background-color] duration-150 hover:bg-ink/[0.07] hover:text-fg',
          open && 'bg-ink/[0.07] text-fg',
          className
        )}
      >
        <ListPlus size={15} strokeWidth={1.6} />
      </button>
      <PlaylistMenu anchor={btn} open={open} onClose={() => setOpen(false)} tracks={tracks} />
    </>
  )
}

function PlaylistMenu({ anchor, open, onClose, tracks }: { anchor: React.RefObject<HTMLElement | null>; open: boolean; onClose: () => void; tracks: PlaylistTrack[] }) {
  const { playlists: list } = usePlaylists()
  const menu = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null)

  useLayoutEffect(() => {
    if (!open || !anchor.current) return
    const r = anchor.current.getBoundingClientRect()
    const height = Math.min(320, 92 + list.length * 34)
    const up = r.bottom + height + 12 > window.innerHeight
    setPos({ top: up ? r.top - 6 : r.bottom + 6, left: Math.max(12, Math.min(r.right - 232, window.innerWidth - 244)), up })
  }, [open, anchor, list.length])

  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key, true)
    window.addEventListener('resize', onClose)
    window.addEventListener('wheel', onClose, { passive: true })
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('wheel', onClose)
    }
  }, [open, onClose, anchor])

  const addTo = (id: string, name: string) => {
    const n = playlists.add(id, tracks)
    onClose()
    if (n > 0) notify({ tone: 'success', title: `Added to ${name}`, body: tracks.length > 1 ? `${n} ${n === 1 ? 'song' : 'songs'} added.` : undefined })
    else notify({ tone: 'info', title: `Already in ${name}` })
  }

  return createPortal(
    <AnimatePresence>
      {open && pos && (
        <motion.div
          ref={menu}
          role="menu"
          initial={{ opacity: 0, y: pos.up ? 4 : -4, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.1 } }}
          transition={t.fast}
          onDoubleClick={(e) => e.stopPropagation()}
          style={{ top: pos.top, left: pos.left, transformOrigin: pos.up ? 'bottom right' : 'top right' }}
          className={cn('glass-popover fixed z-[70] flex w-[232px] flex-col rounded-md p-1.5', pos.up && '-translate-y-full')}
        >
          <p className="small-caps px-2 pb-1 pt-1.5 text-fg-3">Add to playlist</p>
          <button
            role="menuitem"
            onClick={() => {
              onClose()
              createPlaylistDialog.open({ withTracks: tracks })
            }}
            className="flex h-8 items-center gap-2.5 rounded-sm px-2 text-body text-fg transition-colors duration-100 hover:bg-ink/[0.07]"
          >
            <span className="flex size-5 items-center justify-center rounded-[4px] bg-accent/15 text-accent">
              <Plus size={13} strokeWidth={2} />
            </span>
            New playlist
          </button>
          {list.length > 0 && <span className="mx-2 my-1 h-px bg-line" />}
          <div className="max-h-[220px] overflow-y-auto">
            {[...list].reverse().map((p) => {
              const has = tracks.length === 1 && p.tracks.some((x) => x.ref === tracks[0]!.ref)
              return (
                <button
                  key={p.id}
                  role="menuitem"
                  onClick={() => addTo(p.id, p.name)}
                  className="flex h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-body text-fg transition-colors duration-100 hover:bg-ink/[0.07]"
                >
                  <PlaylistCover tracks={p.tracks} cover={p.cover} className="size-5 shrink-0 rounded-[4px]" iconSize="70%" />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  {has && <Check size={13} strokeWidth={2} className="shrink-0 text-accent" aria-label="Already added" />}
                </button>
              )
            })}
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  )
}
