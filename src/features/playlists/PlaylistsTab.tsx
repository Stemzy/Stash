import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, Check, LayoutGrid, List, ListMusic, MoreHorizontal, Pencil, Play, Plus, Search, Shuffle, Trash2, X } from 'lucide-react'
import type { LibraryItem } from '@shared/types/library'
import { useLibrary, libraryTabStore } from '@/features/player/library'
import { player, playerStore, usePlayer } from '@/features/player/model'
import { TrackRow } from '@/features/player/TrackRow'
import { cn, formatRelative } from '@/shared/lib/format'
import { fadeUp, t } from '@/shared/lib/motion'
import { createStore, useStore } from '@/shared/lib/store'
import { Button, IconButton } from '@/shared/ui/Button'
import { EmptyState } from '@/shared/ui/Feedback'
import { ConfirmDialog } from '@/shared/ui/ConfirmDialog'
import { notify } from '@/shared/ui/toast'
import { libraryIdOf, playlists, trackFromItem, usePlaylists, type Playlist, type PlaylistTrack } from './model'
import { AddToPlaylistButton, LikeButton, PlaylistCover, openPlaylistStore, useOpenPlaylist, type SpecialKind } from './parts'
import { createPlaylistDialog } from './CreatePlaylistDialog'
import { playTracks, prepare, resolve, type TrackState } from './play'
import { matchPlaylist, retryNotFound, useMatchProgress } from './importer'
import { ImagePlus, RefreshCw, Wrench } from 'lucide-react'
import { PROBLEM_SHORT } from '@shared/stream'
import { settingsStore, useSettings } from '@/entities/settings/model'
import type { ReadyState } from '@shared/types/playback'
import { notePlaylistOpened, otherPlaylistRefs, preparedPerMinute, readyStore, refreshReadiness, streamRefs, useReadiness } from './readiness'
import { fixMatch } from './FixMatchDialog'
import { api } from '@/shared/api'

// The Library's Playlists tab: a grid (or list) of Liked Songs, On this device
// and your playlists, and each playlist's own page.

type View = 'grid' | 'list'
const VIEW_KEY = 'stash.playlists.view'
const viewStore = createStore<View>((() => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
})())
viewStore.subscribe(() => {
  try {
    localStorage.setItem(VIEW_KEY, viewStore.get())
  } catch {
    /* ignore */
  }
})

export const openPlaylist = (id: string) => {
  libraryTabStore.set('playlists')
  openPlaylistStore.set(id)
}

const UNAVAILABLE: Record<TrackState, string | false> = { ok: false, missing: 'File missing', finding: 'Finding on YouTube…', notfound: 'Not found on YouTube', unavailable: 'Won’t play' }
export const SERVICE_NAME: Record<string, string> = { youtube: 'YouTube', ytmusic: 'YouTube Music', soundcloud: 'SoundCloud', spotify: 'Spotify', apple: 'Apple Music' }
const SERVICE_COLOR: Record<string, string> = { youtube: '#ff0033', ytmusic: '#ff0033', soundcloud: '#ff5500', spotify: '#1ed760', apple: '#fa2d48' }

const songs = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`

function totalTime(tracks: PlaylistTrack[]): string {
  const sec = tracks.reduce((a, x) => a + (x.durationSec ?? 0), 0)
  if (sec < 60) return ''
  const h = Math.floor(sec / 3600)
  const m = Math.round((sec % 3600) / 60)
  return h ? `${h} hr ${m} min` : `${m} min`
}

/** Toolbar for the Playlists tab: search, grid/list, Create playlist. Sits in the Library's top row. */
export function PlaylistsToolbar({ query, onQuery }: { query: string; onQuery: (q: string) => void }) {
  const view = useStore(viewStore)
  return (
    <div className="flex items-center gap-2">
      <SearchBox value={query} onChange={onQuery} placeholder="Search playlists" />
      <div role="radiogroup" aria-label="View" className="flex h-8 items-center rounded-sm border border-ink/[0.09] bg-ink/[0.025] p-0.5">
        {(['grid', 'list'] as const).map((v) => (
          <button
            key={v}
            role="radio"
            aria-checked={view === v}
            aria-label={v === 'grid' ? 'Grid view' : 'List view'}
            title={v === 'grid' ? 'Grid view' : 'List view'}
            onClick={() => viewStore.set(v)}
            className={cn('flex h-full w-8 items-center justify-center rounded-[4px] transition-colors duration-150', view === v ? 'bg-ink/[0.1] text-fg' : 'text-fg-3 hover:text-fg')}
          >
            {v === 'grid' ? <LayoutGrid size={14} strokeWidth={1.75} /> : <List size={15} strokeWidth={1.75} />}
          </button>
        ))}
      </div>
      <Button variant="primary" icon={<Plus size={14} strokeWidth={2} />} onClick={() => createPlaylistDialog.open({ onCreated: openPlaylist })}>
        Create playlist
      </Button>
    </div>
  )
}

export function SearchBox({ value, onChange, placeholder, width = 220 }: { value: string; onChange: (v: string) => void; placeholder: string; width?: number }) {
  return (
    <label
      style={{ width }}
      className={cn(
        'group/search flex h-8 items-center gap-2 rounded-sm border border-ink/[0.09] bg-ink/[0.025] px-2.5',
        'transition-[border-color,box-shadow] duration-150 hover:border-ink/[0.14]',
        'focus-within:border-accent/55 focus-within:focus-halo focus-within:hover:border-accent/55'
      )}
    >
      <Search size={14} strokeWidth={1.75} className="shrink-0 text-fg-3 transition-colors duration-150 group-focus-within/search:text-accent" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-full min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-fg-3 focus-visible:outline-none"
      />
      {value && (
        <button onClick={() => onChange('')} aria-label="Clear search" className="text-fg-3 hover:text-fg">
          <X size={13} strokeWidth={2} />
        </button>
      )}
    </label>
  )
}

// ---- grid -------------------------------------------------------------------

interface Card {
  source?: string
  key: string
  name: string
  meta: string
  special?: SpecialKind
  tracks: PlaylistTrack[]
  cover?: string
  open: () => void
  play?: () => void
  updatedAt?: string
}

export function PlaylistsGrid({ query }: { query: string }) {
  const { playlists: list, liked } = usePlaylists()
  const { items } = useLibrary()
  const view = useStore(viewStore)
  const deviceSongs = useMemo(() => items.filter((i) => i.kind === 'audio'), [items])
  const q = query.trim().toLowerCase()

  const cards: Card[] = [
    {
      key: 'liked',
      name: 'Liked Songs',
      meta: songs(liked.length),
      special: 'liked' as const,
      tracks: liked,
      open: () => openPlaylistStore.set('liked'),
      play: liked.length ? () => void playTracks(liked, { name: 'Liked Songs' }) : undefined
    },
    {
      key: 'device',
      name: 'On this device',
      meta: songs(deviceSongs.length),
      special: 'device' as const,
      tracks: [],
      open: () => libraryTabStore.set('audio'),
      play: deviceSongs.length ? () => void playTracks(deviceSongs.map(trackFromItem), { name: 'Music' }) : undefined
    },
    ...[...list].reverse().map(
      (p): Card => ({
        key: p.id,
        name: p.name,
        meta: songs(p.tracks.length),
        tracks: p.tracks,
        cover: p.cover,
        open: () => openPlaylistStore.set(p.id),
        play: p.tracks.length ? () => playOrSay(p.tracks, { name: p.name }) : undefined,
        updatedAt: p.updatedAt,
        source: p.source?.service
      })
    )
  ].filter((c) => !q || c.name.toLowerCase().includes(q))

  if (cards.length === 0) return <EmptyState compact icon={<Search size={18} strokeWidth={1.5} />} title="No matches" body="Try another search." />

  if (view === 'list')
    return (
      <div className="flex flex-col border-t border-line pt-1">
        {cards.map((c) => (
          <div key={c.key} className="group/row relative -mx-3 flex items-center gap-3.5 rounded-sm px-3 py-2 transition-colors duration-150 hover:bg-ink/[0.035]">
            <button onClick={c.open} className="absolute inset-0 rounded-sm" aria-label={`Open ${c.name}`} />
            <PlaylistCover special={c.special} tracks={c.tracks} cover={c.cover} className="pointer-events-none size-12 shrink-0 rounded-sm" iconSize="44%" />
            <div className="pointer-events-none min-w-0 flex-1">
              <p className="truncate text-body font-medium">{c.name}</p>
              <p className="mt-0.5 truncate text-label text-fg-2">
                {c.special === 'device' ? 'Downloads' : c.special === 'liked' ? 'Auto playlist' : c.source ? SERVICE_NAME[c.source] : 'Playlist'} · {c.meta}
              </p>
            </div>
            {c.updatedAt && <span className="pointer-events-none shrink-0 text-label text-fg-3">Edited {formatRelative(c.updatedAt)}</span>}
            {c.play && (
              <button
                onClick={c.play}
                aria-label={`Play ${c.name}`}
                className="relative flex size-8 shrink-0 items-center justify-center rounded-full bg-fg text-[var(--color-base)] opacity-0 transition-[opacity,transform] duration-150 hover:scale-105 focus-visible:opacity-100 group-hover/row:opacity-100"
              >
                <Play size={12} strokeWidth={0} fill="currentColor" className="translate-x-px" />
              </button>
            )}
          </div>
        ))}
      </div>
    )

  return (
    <div className="grid grid-cols-3 gap-x-5 gap-y-6 lg:grid-cols-4">
      <AnimatePresence initial={false}>
        {cards.map((c) => (
          <motion.div key={c.key} layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={t.base} className="group/card relative">
            <button onClick={c.open} className="block w-full rounded-md text-left">
              <span className="relative block aspect-square overflow-hidden rounded-md shadow-[var(--shadow-card)]">
                <PlaylistCover special={c.special} tracks={c.tracks} cover={c.cover} className="size-full transition-[filter] duration-200 ease-out-soft group-hover/card:brightness-[1.06]" />
                <span className="pointer-events-none absolute inset-0 rounded-md ring-1 ring-inset ring-ink/[0.08] transition-[box-shadow] duration-200 group-hover/card:ring-ink/[0.18]" />
                {c.source && (
                  <span className="media-dark absolute left-2 top-2 flex h-5 items-center gap-1 rounded-full bg-black/55 pl-1.5 pr-2 text-[10px] font-medium text-white/90 backdrop-blur-md">
                    <span className="size-1.5 rounded-full" style={{ background: SERVICE_COLOR[c.source] }} />
                    {SERVICE_NAME[c.source]}
                  </span>
                )}
              </span>
              <p className="mt-2.5 truncate text-body font-semibold" title={c.name}>
                {c.name}
              </p>
              <p className="mt-0.5 truncate text-label text-fg-2">{c.meta}</p>
            </button>
            {c.play && (
              // Same square as the cover, so the button sits in its corner.
              <span className="pointer-events-none absolute inset-x-0 top-0 aspect-square">
                <button
                  onClick={c.play}
                  aria-label={`Play ${c.name}`}
                  className={cn(
                    'pointer-events-auto absolute bottom-2.5 right-2.5 flex size-10 items-center justify-center rounded-full bg-white text-black shadow-[0_6px_18px_rgb(0_0_0/0.4)]',
                    'translate-y-1.5 opacity-0 transition-[opacity,transform] duration-200 ease-out-soft hover:scale-105 focus-visible:translate-y-0 focus-visible:opacity-100 group-hover/card:translate-y-0 group-hover/card:opacity-100'
                  )}
                >
                  <Play size={15} strokeWidth={0} fill="currentColor" className="translate-x-px" />
                </button>
              </span>
            )}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}

function playOrSay(tracks: PlaylistTrack[], opts?: Parameters<typeof playTracks>[1]) {
  if (!playTracks(tracks, opts)) notify({ tone: 'info', title: 'Nothing to play', body: 'The songs in this playlist are missing from your Library.' })
}

// ---- playlist page ----------------------------------------------------------

export function PlaylistPage() {
  const id = useOpenPlaylist()
  const { playlists: list, liked } = usePlaylists()
  const { items } = useLibrary()
  const music = usePlayer()
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const isLiked = id === 'liked'
  const pl: Playlist | undefined = isLiked ? undefined : list.find((p) => p.id === id)

  // A playlist deleted elsewhere: go back to the grid.
  useEffect(() => {
    if (id && !isLiked && !pl) openPlaylistStore.set(null)
  }, [id, isLiked, pl])

  const tracks = isLiked ? liked : (pl?.tracks ?? [])
  // Rows keep their click handlers between redraws, so handlers read the latest list from here.
  const latest = useRef({ tracks, name: '' })
  latest.current.tracks = tracks
  const rows = useMemo(() => resolve(tracks, items), [tracks, items])
  const q = query.trim().toLowerCase()
  const shown = q ? rows.filter((r) => `${r.track.title} ${r.track.artist ?? ''}`.toLowerCase().includes(q)) : rows
  const playable = rows.filter((r) => r.item).length
  const progress = useMatchProgress(pl?.id)
  const notFound = rows.filter((r) => r.state === 'notfound').length
  const finding = rows.filter((r) => r.state === 'finding').length

  // Opening a playlist prepares all of it in the background: songs on screen first,
  // then ones you've played recently, then the rest in order. Again (shortly after)
  // whenever its songs change, e.g. as imported songs get matched.
  const refs = useMemo(() => streamRefs(tracks), [tracks])
  const refsKey = refs.join('|')
  const { playback } = useSettings()
  const auto = playback.smart && playback.onOpen
  const sentFor = useRef('')
  useEffect(() => {
    if (!refs.length) return
    void refreshReadiness(refs)
    if (!auto) return
    const key = id ?? ''
    const send = () => {
      sentFor.current = key
      void api.stream.setActive(refs, otherPlaylistRefs(key))
    }
    if (sentFor.current !== key) {
      notePlaylistOpened(key)
      send()
      return
    }
    const timer = setTimeout(send, 600)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refsKey, auto])
  // Leaving the playlist: keep going, unless "Continue preparation while browsing" is off.
  useEffect(
    () => () => {
      sentFor.current = ''
      if (!settingsStore.get().playback.whileBrowsing) void api.stream.setActive([])
    },
    [id]
  )
  // Songs on screen go first (P3), checked again as you scroll.
  const listRef = useRef<HTMLDivElement>(null)
  const shownRef = useRef(shown)
  shownRef.current = shown
  useEffect(() => {
    if (!auto) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      timer = undefined
      const want = visibleRefs(listRef.current, shownRef.current)
      const st = readyStore.get()
      const todo = want.filter((r) => !['ready', 'cached', 'unavailable', 'working'].includes(st[r] ?? ''))
      if (todo.length) void api.stream.prepare(todo, 3)
    }
    const onScroll = () => {
      if (!timer) timer = setTimeout(check, 300)
    }
    timer = setTimeout(check, 350)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('scroll', onScroll, true)
      clearTimeout(timer)
    }
  }, [refsKey, auto])
  const ready = useReadiness()
  const prep = prepSummary(tracks, refs, ready)
  const preparing = playback.smart && refs.length > 0 && prep.remaining > 0
  const eta = preparing && !playback.paused ? etaText(prep.remaining) : null

  if (!id || (!isLiked && !pl)) return null
  const name = isLiked ? 'Liked Songs' : pl!.name
  latest.current.name = name
  const back = () => openPlaylistStore.set(null)

  return (
    <motion.div {...fadeUp} transition={t.base}>
      <Button variant="ghost" size="sm" icon={<ArrowLeft size={14} strokeWidth={1.5} />} onClick={back} className="-ml-2 mb-4">
        Playlists
      </Button>

      {/* Header */}
      <div className="flex items-end gap-6">
        {pl ? (
          // Your playlist's cover: click to choose your own picture (opens Edit details).
          <button
            onClick={() => createPlaylistDialog.open({ edit: pl })}
            aria-label="Change cover"
            title="Change cover"
            className="group relative block size-[184px] shrink-0 overflow-hidden rounded-md shadow-[0_18px_40px_rgb(0_0_0/0.35)] outline-none focus-visible:focus-halo"
          >
            <PlaylistCover tracks={tracks} cover={pl.cover} className="size-full" />
            <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/50 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
              <ImagePlus size={26} strokeWidth={1.5} />
              <span className="text-label font-medium">Choose image</span>
            </span>
            <span className="pointer-events-none absolute inset-0 rounded-md ring-1 ring-inset ring-ink/[0.08]" />
          </button>
        ) : (
          <span className="relative block size-[184px] shrink-0 overflow-hidden rounded-md shadow-[0_18px_40px_rgb(0_0_0/0.35)]">
            <PlaylistCover special="liked" tracks={tracks} className="size-full" />
            <span className="pointer-events-none absolute inset-0 rounded-md ring-1 ring-inset ring-ink/[0.08]" />
          </span>
        )}
        <div className="min-w-0 flex-1 pb-1">
          <p className="small-caps text-fg-3">{isLiked ? 'Auto playlist' : 'Playlist'}</p>
          <h1 className="mt-1.5 truncate text-[30px] font-bold leading-[36px] tracking-[-0.02em]" title={name}>
            {name}
          </h1>
          {pl?.description && <p className="mt-1.5 line-clamp-2 max-w-[520px] text-body text-fg-2">{pl.description}</p>}
          <p className="mt-2 text-label text-fg-3">
            {[songs(tracks.length), totalTime(tracks), pl?.source ? `from ${SERVICE_NAME[pl.source.service]}` : ''].filter(Boolean).join(' · ')}
          </p>
          <div className="mt-4 flex items-center gap-2">
            <button
              onClick={() => playOrSay(tracks, { name })}
              disabled={playable === 0}
              aria-label={`Play ${name}`}
              className="flex size-11 items-center justify-center rounded-full bg-accent text-on-accent shadow-[0_4px_14px_rgb(0_0_0/0.3)] transition-[background-color,transform,opacity] duration-150 hover:scale-[1.04] hover:bg-accent-hover active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40"
            >
              <Play size={17} strokeWidth={0} fill="currentColor" className="translate-x-px" />
            </button>
            <IconButton label="Shuffle play" onClick={() => playOrSay(tracks, { shuffle: true, name })} disabled={playable === 0} className="size-9">
              <Shuffle size={16} strokeWidth={1.75} />
            </IconButton>
            {pl && (
              <Button icon={<Plus size={14} strokeWidth={2} />} onClick={() => setAdding(true)} className="ml-1">
                Add songs
              </Button>
            )}
            {pl && <MoreMenu onEdit={() => createPlaylistDialog.open({ edit: pl })} onDelete={() => setConfirmDelete(true)} />}
            <div className="flex-1" />
            {tracks.length > 0 && <SearchBox value={query} onChange={setQuery} placeholder="Find in playlist" width={200} />}
          </div>
        </div>
      </div>

      {/* Finding Spotify songs on YouTube */}
      {(progress || preparing || (pl && (finding > 0 || notFound > 0))) && (
        <div className="mt-6 flex items-center gap-3 rounded-md border border-ink/[0.08] bg-ink/[0.03] px-3.5 py-2.5">
          {progress ? (
            <>
              <RefreshCw size={14} strokeWidth={1.75} className="shrink-0 animate-spin text-accent [animation-duration:1.6s]" />
              <span className="shrink-0 text-label text-fg">Finding songs on YouTube</span>
              <span className="relative h-1 flex-1 overflow-hidden rounded-full bg-ink/[0.1]">
                <motion.span className="absolute inset-y-0 left-0 rounded-full bg-accent" animate={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} transition={t.panel} />
              </span>
              <span className="tabular shrink-0 text-label text-fg-2">
                {progress.done} of {progress.total}
                {prep.ready > 0 && <span className="text-fg-3"> · {prep.ready} ready</span>}
              </span>
            </>
          ) : preparing ? (
            <>
              <RefreshCw size={14} strokeWidth={1.75} className={cn('shrink-0 text-fg-3', !playback.paused && 'animate-spin [animation-duration:1.8s]')} />
              <span className="shrink-0 text-label text-fg-2">{playback.paused ? 'Preparation paused' : 'Preparing playlist'}</span>
              <span className="relative h-1 flex-1 overflow-hidden rounded-full bg-ink/[0.08]">
                <motion.span className="absolute inset-y-0 left-0 rounded-full bg-fg-3" animate={{ width: `${(prep.ready / refs.length) * 100}%` }} transition={t.panel} />
              </span>
              <span className="tabular shrink-0 text-label text-fg-3" title={prep.checked ? `${prep.checked} more played fine last time and are being looked up again.` : undefined}>
                {[`${prep.ready}/${refs.length} ready`, refs.length < tracks.length ? `${refs.length}/${tracks.length} matched` : '', prep.unavailable ? `${prep.unavailable} unavailable` : '', eta ?? ''].filter(Boolean).join(' · ')}
              </span>
            </>
          ) : pl && finding > 0 ? (
            <>
              <span className="flex-1 text-label text-fg-2">{songs(finding)} still to find on YouTube.</span>
              <Button size="sm" onClick={() => void matchPlaylist(pl.id)}>
                Find now
              </Button>
            </>
          ) : (
            pl && <>
              <span className="flex-1 text-label text-fg-2">
                {notFound} {notFound === 1 ? 'song wasn’t' : 'songs weren’t'} found on YouTube.
              </span>
              <Button size="sm" variant="ghost" onClick={() => retryNotFound(pl.id)}>
                Try again
              </Button>
            </>
          )}
        </div>
      )}

      {/* Songs */}
      <div className="mt-7">
        {tracks.length === 0 ? (
          <EmptyState
            icon={<ListMusic size={18} strokeWidth={1.5} />}
            title={isLiked ? 'No liked songs yet' : 'This playlist is empty'}
            body={isLiked ? 'Tap the heart on any song to save it here.' : 'Add songs from your Music library.'}
            action={pl ? <Button onClick={() => setAdding(true)}>Add songs</Button> : <Button onClick={() => libraryTabStore.set('audio')}>Go to Music</Button>}
          />
        ) : shown.length === 0 ? (
          <EmptyState compact icon={<Search size={18} strokeWidth={1.5} />} title="No matches" body="Try another search." />
        ) : (
          // Rows off screen are skipped by layout and paint (each keeps its 60 px place), so long playlists stay smooth.
          <div ref={listRef} className="flex flex-col border-t border-line pt-1 [&>*]:[contain-intrinsic-size:auto_60px] [&>*]:[content-visibility:auto]">
            {shown.map(({ track, item, state }, idx) => {
              const isCurrent = !!item && music.current?.id === item.id
              return (
                <TrackRow
                  key={track.ref}
                  track={{ key: track.ref, title: track.title, artist: track.artist, durationSec: track.durationSec, artworkUrl: track.artworkUrl }}
                  index={idx}
                  isCurrent={isCurrent}
                  playing={music.playing}
                  unavailable={!item && (state === 'unavailable' && track.check?.why ? PROBLEM_SHORT[track.check.why] : UNAVAILABLE[state])}
                  onPlay={() => (playerStore.get().current?.id === item?.id && item ? player.toggle() : playOrSay(latest.current.tracks, { from: track.ref, name: latest.current.name }))}
                  rowVersion={`${pl?.id ?? 'liked'}|${pl?.name ?? ''}|${state}`}
                  onHover={() => prepare(track.ref)}
                  actionsWidth={(pl ? 104 : 72) + (track.ref.startsWith('local:') ? 0 : 32)}
                  actions={
                    <>
                      {!track.ref.startsWith('local:') && (
                        <IconButton label={`Fix ${track.title}`} title="Fix this song: check again, find another version or use your own link" onClick={() => fixMatch.open(track)} className={state !== 'ok' && !item ? 'text-warning' : undefined}>
                          <Wrench size={14} strokeWidth={1.6} />
                        </IconButton>
                      )}
                      <LikeButton track={track} />
                      <AddToPlaylistButton tracks={[track]} />
                      {pl ? (
                        <IconButton label={`Remove ${track.title} from ${pl.name}`} onClick={() => playlists.removeTrack(pl.id, track.ref)} className="hover:text-danger">
                          <X size={15} strokeWidth={1.75} />
                        </IconButton>
                      ) : null}
                    </>
                  }
                />
              )
            })}
          </div>
        )}
      </div>

      {pl && <AddSongsDialog open={adding} playlist={pl} onClose={() => setAdding(false)} />}
      <ConfirmDialog
        open={confirmDelete}
        title="Delete playlist?"
        confirmLabel="Delete"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          if (!pl) return
          setConfirmDelete(false)
          back()
          playlists.remove(pl.id)
          notify({ tone: 'success', title: `Deleted ${pl.name}`, body: 'Your songs are still in your Library.' })
        }}
        body={
          <>
            <span className="font-medium text-fg">{pl?.name}</span> will be deleted. The songs stay in your Library.
          </>
        }
      />
    </motion.div>
  )
}

function MoreMenu({ onEdit, onDelete }: { onEdit: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  const item = (icon: ReactNode, label: string, fn: () => void, danger?: boolean) => (
    <button
      role="menuitem"
      onClick={() => {
        setOpen(false)
        fn()
      }}
      className={cn('flex h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-body transition-colors duration-100 hover:bg-ink/[0.07]', danger ? 'text-danger' : 'text-fg')}
    >
      {icon}
      {label}
    </button>
  )
  return (
    <div ref={box} className="relative">
      <IconButton label="More options" onClick={() => setOpen((o) => !o)} className={cn('size-9', open && 'bg-ink/[0.07] text-fg')}>
        <MoreHorizontal size={17} strokeWidth={1.75} />
      </IconButton>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={t.fast}
            style={{ transformOrigin: 'top left' }}
            className="glass-popover absolute left-0 top-10 z-30 w-[184px] rounded-md p-1.5"
          >
            {item(<Pencil size={14} strokeWidth={1.75} className="text-fg-2" />, 'Edit details', onEdit)}
            {item(<Trash2 size={14} strokeWidth={1.75} />, 'Delete playlist', onDelete, true)}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// ---- add songs --------------------------------------------------------------

/** Pick songs from your Music library to add to a playlist. */
function AddSongsDialog({ open, playlist, onClose }: { open: boolean; playlist: Playlist; onClose: () => void }) {
  const { items } = useLibrary()
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const inList = useMemo(() => new Set(playlist.tracks.map((x) => libraryIdOf(x.ref))), [playlist.tracks])
  const music = useMemo(() => items.filter((i) => i.kind === 'audio'), [items])
  const q = query.trim().toLowerCase()
  const shown = q ? music.filter((i) => `${i.title} ${i.creator ?? ''}`.toLowerCase().includes(q)) : music

  useEffect(() => {
    if (!open) return
    setQuery('')
    setPicked(new Set())
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [open, onClose])

  const toggle = (i: LibraryItem) =>
    setPicked((s) => {
      const n = new Set(s)
      if (n.has(i.id)) n.delete(i.id)
      else n.add(i.id)
      return n
    })

  const add = () => {
    const chosen = music.filter((i) => picked.has(i.id)).map(trackFromItem)
    const n = playlists.add(playlist.id, chosen)
    onClose()
    if (n) notify({ tone: 'success', title: `Added to ${playlist.name}`, body: `${songs(n)} added.` })
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="glass-scrim fixed inset-0 z-[60] flex items-center justify-center p-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.16 } }}
          transition={t.panel}
          onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={`Add songs to ${playlist.name}`}
            initial={{ opacity: 0, y: 8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.99, transition: { duration: 0.14 } }}
            transition={t.panel}
            className="glass-panel flex max-h-[min(620px,86vh)] w-full max-w-[520px] flex-col rounded-[18px] p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[18px] font-semibold leading-6 tracking-[-0.01em]">Add songs</h2>
                <p className="mt-1 truncate text-label text-fg-2">to {playlist.name}</p>
              </div>
              <IconButton label="Close" onClick={onClose}>
                <X size={16} strokeWidth={1.75} />
              </IconButton>
            </div>
            <div className="mt-4">
              <SearchBox value={query} onChange={setQuery} placeholder="Search your music" width={480} />
            </div>
            <div className="-mx-2 mt-3 min-h-[120px] flex-1 overflow-y-auto px-2">
              {music.length === 0 ? (
                <EmptyState compact icon={<ListMusic size={18} strokeWidth={1.5} />} title="No music yet" body="Download some songs first, or wait for streaming in the next update." />
              ) : shown.length === 0 ? (
                <EmptyState compact icon={<Search size={18} strokeWidth={1.5} />} title="No matches" body="Try another search." />
              ) : (
                shown.map((i) => {
                  const already = inList.has(i.id)
                  const on = picked.has(i.id)
                  return (
                    <button
                      key={i.id}
                      disabled={already}
                      onClick={() => toggle(i)}
                      aria-pressed={on}
                      className={cn('flex w-full items-center gap-3 rounded-sm px-2 py-2 text-left transition-colors duration-100', on ? 'bg-accent/[0.09]' : 'hover:bg-ink/[0.045]', already && 'opacity-50')}
                    >
                      <span className="relative size-9 shrink-0 overflow-hidden rounded-[5px] bg-ink/[0.06]">
                        {i.thumbnailUrl && <img src={i.thumbnailUrl} alt="" className="size-full object-cover" draggable={false} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium">{i.title}</span>
                        <span className="block truncate text-label text-fg-2">{already ? 'Already in this playlist' : (i.creator ?? i.extractor)}</span>
                      </span>
                      <span
                        className={cn(
                          'flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors duration-150',
                          on || already ? 'border-accent bg-accent text-on-accent' : 'border-ink/[0.2]'
                        )}
                      >
                        {(on || already) && <Check size={12} strokeWidth={2.5} />}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button onClick={onClose} className="h-11 rounded-[12px] bg-ink/[0.06] text-body font-semibold text-fg transition-[background-color,transform] duration-150 hover:bg-ink/[0.1] active:scale-[0.98]">
                Cancel
              </button>
              <button
                onClick={add}
                disabled={picked.size === 0}
                className="h-11 rounded-[12px] bg-fg text-body font-semibold text-[var(--color-base)] transition-[background-color,opacity,transform] duration-150 hover:bg-fg/90 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40"
              >
                {picked.size ? `Add ${songs(picked.size)}` : 'Add'}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

// ---- preparation indicator ---------------------------------------------------------

/** Where a playlist's songs stand. Songs that can't play or failed for now don't hold it up. */
function prepSummary(tracks: PlaylistTrack[], refs: string[], ready: Record<string, ReadyState>) {
  const c = { ready: 0, unavailable: 0, checked: 0, remaining: 0 }
  const failed = new Set(tracks.filter((t) => t.check?.ok === false).map((t) => t.ref))
  for (const r of refs) {
    const s = ready[r]
    if (s === 'ready' || s === 'cached') c.ready++
    else if (s === 'unavailable' || failed.has(r)) c.unavailable++
    else if (s === 'temporary') continue
    else {
      if (s === 'checked') c.checked++
      c.remaining++
    }
  }
  return c
}

/** "about 3 min left", from measured speed only (nothing until there's enough to go on). */
function etaText(remaining: number): string | null {
  const perMin = preparedPerMinute()
  if (!perMin || remaining < 3) return null
  const min = remaining / perMin
  return min < 1 ? 'under a minute left' : `about ${Math.ceil(min)} min left`
}

/** The streamed songs whose rows are on screen (rows are in order, so a quick search finds the first). */
function visibleRefs(list: HTMLDivElement | null, shown: { track: PlaylistTrack }[]): string[] {
  if (!list) return []
  const rows = list.children
  const n = Math.min(rows.length, shown.length)
  if (!n) return []
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid]!.getBoundingClientRect().bottom < 0) lo = mid + 1
    else hi = mid
  }
  const out: string[] = []
  const bottom = window.innerHeight
  for (let i = lo; i < n && out.length < 40; i++) {
    if (rows[i]!.getBoundingClientRect().top > bottom) break
    const ref = shown[i]!.track.ref
    if (ref.startsWith('yt:') || ref.startsWith('sc:')) out.push(ref)
  }
  return out
}
