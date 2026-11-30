import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Heart, ImagePlus, Link2, Loader2, Music2, Plus } from 'lucide-react'
import { detectPlaylist, type ImportPreview } from '@shared/stream'
import type { SpotifyPlaylistSummary } from '@shared/types/accounts'
import { api } from '@/shared/api'
import { useSpotify, refreshSpotify, SPOTIFY_GREEN } from '@/features/accounts/spotify'
import { openSettings } from '@/widgets/SettingsModal'
import { importPlaylist } from './importer'
import { createStore, useStore } from '@/shared/lib/store'
import { cn } from '@/shared/lib/format'
import { t } from '@/shared/lib/motion'
import { notify } from '@/shared/ui/toast'
import { DESCRIPTION_MAX, NAME_MAX, playlists, type Playlist, type PlaylistTrack } from './model'
import { PlaylistCover } from './parts'
import { COVER_ACCEPT, squareCover } from './coverImage'

// "Create playlist" (From scratch / Import) and "Edit details", one dialog.

type Mode = 'scratch' | 'import'
interface DialogState {
  open: boolean
  /** Editing an existing playlist instead of making one. */
  edit?: Playlist
  /** Songs to put in the new playlist (from "Add to playlist → New playlist"). */
  withTracks?: PlaylistTrack[]
  /** Called with the new playlist's id after it's made. */
  onCreated?: (id: string) => void
}

const store = createStore<DialogState>({ open: false })
export const createPlaylistDialog = {
  open: (o: Omit<DialogState, 'open'> = {}) => store.set({ ...o, open: true }),
  close: () => store.set((s) => ({ ...s, open: false }))
}

/** Services a pasted link can come from. */
const SERVICES: { name: string; test: RegExp; color: string }[] = [
  { name: 'YouTube Music', test: /^https?:\/\/music\.youtube\.com\//i, color: '#ff0033' },
  { name: 'YouTube', test: /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i, color: '#ff0033' },
  { name: 'SoundCloud', test: /^https?:\/\/(www\.|m\.|on\.)?soundcloud\.com\//i, color: '#ff5500' },
  { name: 'Spotify', test: /^https?:\/\/open\.spotify\.com\//i, color: '#1ed760' },
  { name: 'Apple Music', test: /^https?:\/\/music\.apple\.com\//i, color: '#fa2d48' }
]
export const detectService = (url: string) => SERVICES.find((s) => s.test.test(url.trim())) ?? null

export function CreatePlaylistDialog() {
  const s = useStore(store)
  return <AnimatePresence>{s.open && <Dialog key={s.edit?.id ?? 'new'} state={s} />}</AnimatePresence>
}

function Dialog({ state }: { state: DialogState }) {
  const editing = !!state.edit
  const [mode, setMode] = useState<Mode>('scratch')
  const [name, setName] = useState(state.edit?.name ?? '')
  const [description, setDescription] = useState(state.edit?.description ?? '')
  const [showDescription, setShowDescription] = useState(!!state.edit?.description)
  const [link, setLink] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  const descRef = useRef<HTMLTextAreaElement>(null)
  const service = detectService(link)
  const found = link.trim() ? detectPlaylist(link.trim()) : null
  const [reading, setReading] = useState(false)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [readError, setReadError] = useState('')
  const [importName, setImportName] = useState('')
  const spotify = useSpotify()
  const [mine, setMine] = useState<SpotifyPlaylistSummary[] | null>(null)
  // Cover: undefined = unchanged, null = back to the song mosaic, a data: URL = a new picture (saved on Create/Save).
  const [coverDraft, setCoverDraft] = useState<string | null | undefined>(undefined)
  const [coverError, setCoverError] = useState('')
  const [saving, setSaving] = useState(false)
  const shownCover = coverDraft === undefined ? state.edit?.cover : (coverDraft ?? undefined)
  const pickCover = async (file: File) => {
    setCoverError('')
    try {
      setCoverDraft(await squareCover(file))
    } catch (e) {
      setCoverError(e instanceof Error ? e.message : 'That image couldn’t be used.')
    }
  }
  const canSubmit = (mode === 'scratch' ? name.trim().length > 0 : !!preview && !reading) && !saving

  // Reads a pasted playlist link by itself (a moment after typing stops).
  useEffect(() => {
    setPreview(null)
    setReadError('')
    if (mode !== 'import' || !found || found.service === 'apple') return
    let live = true
    const id = setTimeout(async () => {
      setReading(true)
      const r = await api.stream.readPlaylist(link.trim())
      if (!live) return
      setReading(false)
      if (r.ok) {
        setPreview(r.preview)
        setImportName(r.preview.name.slice(0, NAME_MAX))
      } else setReadError(r.message)
    }, 350)
    return () => {
      live = false
      clearTimeout(id)
      setReading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link, mode])

  // Connected to Spotify: offer your own playlists to pick from.
  useEffect(() => {
    if (mode !== 'import') return
    void refreshSpotify()
  }, [mode])
  useEffect(() => {
    if (mode !== 'import' || !spotify?.connected || mine) return
    void api.spotify.playlists().then((r) => setMine(r.ok ? r.playlists : []))
  }, [mode, spotify?.connected, mine])

  useEffect(() => {
    const id = setTimeout(() => nameRef.current?.focus(), 60)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && createPlaylistDialog.close()
    window.addEventListener('keydown', key)
    return () => {
      clearTimeout(id)
      window.removeEventListener('keydown', key)
    }
  }, [])

  const submit = async () => {
    if (!canSubmit) return
    if (mode === 'import' && preview) {
      const p = importPlaylist(preview, link.trim(), importName.trim())
      createPlaylistDialog.close()
      const toFind = preview.tracks.filter((t) => t.ref.startsWith('sp:')).length
      notify({ tone: 'success', title: `Imported ${p.name}`, body: toFind ? `Finding ${toFind} ${toFind === 1 ? 'song' : 'songs'} on YouTube…` : `${preview.tracks.length} songs ready to play.` })
      state.onCreated?.(p.id)
      return
    }
    // A new picture is saved first (as a small file); null goes back to the mosaic.
    let cover: string | null | undefined = coverDraft === null ? null : undefined
    if (typeof coverDraft === 'string') {
      setSaving(true)
      cover = await api.covers.save(coverDraft)
      setSaving(false)
      if (!cover) {
        setCoverError('The picture couldn’t be saved. Try another one.')
        return
      }
    }
    if (state.edit) {
      playlists.edit(state.edit.id, { name, description, cover })
      createPlaylistDialog.close()
      return
    }
    const p = playlists.create(name, description)
    if (cover) playlists.edit(p.id, { cover })
    const n = state.withTracks?.length ? playlists.add(p.id, state.withTracks) : 0
    createPlaylistDialog.close()
    notify({ tone: 'success', title: `Created ${p.name}`, body: n ? `${n} ${n === 1 ? 'song' : 'songs'} added.` : undefined })
    state.onCreated?.(p.id)
  }

  const title = editing ? 'Edit details' : mode === 'scratch' ? 'From scratch' : 'Import'
  const subtitle = editing ? 'Change the cover, name or description' : mode === 'scratch' ? 'Create a brand new empty playlist' : 'Bring in a playlist from another app'

  return (
    <motion.div
      className="glass-scrim fixed inset-0 z-[65] flex items-center justify-center p-6"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.16 } }}
      transition={t.panel}
      onMouseDown={(e) => e.target === e.currentTarget && createPlaylistDialog.close()}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        initial={{ opacity: 0, y: 8, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 4, scale: 0.99, transition: { duration: 0.14 } }}
        transition={t.panel}
        className="glass-panel w-full max-w-[440px] rounded-[18px] p-5"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <motion.div key={title} initial={{ opacity: 0.4 }} animate={{ opacity: 1 }} transition={t.fast}>
            <h2 className="text-[18px] font-semibold leading-6 tracking-[-0.01em]">{title}</h2>
            <p className="mt-1 text-label text-fg-2">{subtitle}</p>
          </motion.div>

          {!editing && (
            <div role="tablist" aria-label="How to make the playlist" className="mt-4 grid grid-cols-2 gap-1 rounded-[12px] bg-ink/[0.05] p-1">
              {(['scratch', 'import'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={mode === m}
                  onClick={() => {
                    setMode(m)
                    if (m === 'scratch') setTimeout(() => nameRef.current?.focus(), 0)
                  }}
                  className={cn('relative h-9 rounded-[9px] text-body font-medium transition-colors duration-150', mode === m ? 'text-fg' : 'text-fg-2 hover:text-fg')}
                >
                  {mode === m && (
                    <motion.span
                      layoutId="create-playlist-tab"
                      transition={t.panel}
                      className="absolute inset-0 rounded-[9px] bg-ink/[0.1] shadow-[inset_0_1px_0_var(--glass-highlight),0_1px_3px_rgb(0_0_0/0.15)]"
                    />
                  )}
                  <span className="relative">{m === 'scratch' ? 'From scratch' : 'Import'}</span>
                </button>
              ))}
            </div>
          )}

          <AnimatePresence mode="wait" initial={false}>
            {mode === 'scratch' ? (
              <motion.div key="scratch" initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -6 }} transition={t.fast} className="mt-4 flex gap-4">
                <CoverPicker
                  src={shownCover}
                  tracks={state.edit?.tracks ?? state.withTracks ?? []}
                  onFile={(f) => void pickCover(f)}
                  onRemove={() => setCoverDraft(null)}
                />
                <div className="min-w-0 flex-1">
                <Field>
                  <input
                    ref={nameRef}
                    value={name}
                    maxLength={NAME_MAX}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Playlist name"
                    aria-label="Playlist name"
                    className="h-11 min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-fg-3"
                  />
                  <span className={cn('tabular shrink-0 text-meta', name.length >= NAME_MAX ? 'text-warning' : 'text-fg-3')}>
                    {name.length}/{NAME_MAX}
                  </span>
                </Field>

                <AnimatePresence initial={false} mode="popLayout">
                  {showDescription ? (
                    <motion.div key="desc" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={t.panel} className="overflow-hidden">
                      <Field className="mt-2.5 items-start">
                        <textarea
                          ref={descRef}
                          value={description}
                          maxLength={DESCRIPTION_MAX}
                          onChange={(e) => setDescription(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit()
                          }}
                          placeholder="Description (optional)"
                          aria-label="Description"
                          rows={3}
                          className="min-h-[64px] w-full flex-1 resize-none bg-transparent py-3 text-body leading-[19px] outline-none placeholder:text-fg-3"
                        />
                      </Field>
                    </motion.div>
                  ) : (
                    <motion.button
                      key="add-desc"
                      type="button"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={t.fast}
                      onClick={() => {
                        setShowDescription(true)
                        setTimeout(() => descRef.current?.focus(), 60)
                      }}
                      className="mt-2.5 flex items-center gap-1 text-label text-fg-2 transition-colors duration-150 hover:text-fg"
                    >
                      <Plus size={12} strokeWidth={2} />
                      Description (optional)
                    </motion.button>
                  )}
                </AnimatePresence>
                {coverError && <p className="mt-2 text-label text-danger">{coverError}</p>}
                </div>
              </motion.div>
            ) : (
              <motion.div key="import" initial={{ opacity: 0, x: 6 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 6 }} transition={t.fast}>
                <Field className="mt-4">
                  <Link2 size={15} strokeWidth={1.75} className="shrink-0 text-fg-3" />
                  <input
                    autoFocus
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                    placeholder="Paste a playlist link"
                    aria-label="Playlist link"
                    spellCheck={false}
                    className="h-11 min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-fg-3"
                  />
                  {reading ? (
                    <Loader2 size={15} strokeWidth={2} className="shrink-0 animate-spin text-fg-3" aria-label="Reading playlist" />
                  ) : (
                    service && (
                      <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-ink/[0.06] py-0.5 pl-1.5 pr-2 text-meta font-medium text-fg-2">
                        <span className="size-2 rounded-full" style={{ background: service.color }} />
                        {service.name}
                      </span>
                    )
                  )}
                </Field>

                {!link.trim() && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {SERVICES.map((sv) => (
                      <span key={sv.name} className="flex items-center gap-1.5 rounded-full border border-ink/[0.08] px-2 py-0.5 text-meta text-fg-3">
                        <span className="size-1.5 rounded-full" style={{ background: sv.color }} />
                        {sv.name}
                      </span>
                    ))}
                  </div>
                )}

                <AnimatePresence mode="wait" initial={false}>
                  {preview ? (
                    <motion.div key="preview" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={t.base} className="mt-3 rounded-[12px] bg-ink/[0.04] p-3">
                      <div className="flex items-center gap-3">
                        <span className="relative size-14 shrink-0 overflow-hidden rounded-[8px] bg-ink/[0.08]">
                          {preview.coverUrl ? <img src={preview.coverUrl} alt="" className="size-full object-cover" draggable={false} /> : <Music2 size={18} className="m-[19px] text-fg-3" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <input
                            value={importName}
                            maxLength={NAME_MAX}
                            onChange={(e) => setImportName(e.target.value)}
                            aria-label="Name for the imported playlist"
                            className="-ml-1.5 h-7 w-full rounded-[6px] bg-transparent px-1.5 text-body font-semibold outline-none transition-colors duration-150 hover:bg-ink/[0.05] focus:bg-ink/[0.07]"
                          />
                          <p className="text-label text-fg-2">
                            {preview.tracks.length} {preview.tracks.length === 1 ? 'song' : 'songs'}
                            {preview.tracks.some((x) => x.ref.startsWith('sp:')) ? ' · found on YouTube after import' : ' · ready to stream'}
                          </p>
                        </div>
                      </div>
                      {preview.note && <p className="mt-2.5 border-t border-ink/[0.06] pt-2.5 text-label text-fg-2">{preview.note}</p>}
                    </motion.div>
                  ) : reading ? (
                    <motion.p key="reading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={t.fast} className="mt-3 rounded-[10px] bg-ink/[0.04] px-3 py-2.5 text-label text-fg-2">
                      Reading the playlist… Big playlists can take a little while.
                    </motion.p>
                  ) : readError || (link.trim() && !found) || found?.service === 'apple' ? (
                    <motion.p key="err" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={t.fast} className="mt-3 rounded-[10px] bg-danger/[0.08] px-3 py-2.5 text-label text-fg">
                      {found?.service === 'apple'
                        ? 'Apple Music links are coming in the next update.'
                        : readError || 'Paste a playlist link from YouTube, YouTube Music, SoundCloud or Spotify (a playlist or album, not a single song).'}
                    </motion.p>
                  ) : spotify?.connected && !link.trim() ? (
                    <motion.div key="mine" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={t.fast} className="mt-3">
                      <p className="small-caps mb-1.5 flex items-center gap-1.5 text-fg-3">
                        <span className="size-1.5 rounded-full" style={{ background: SPOTIFY_GREEN }} />
                        Your Spotify
                      </p>
                      <div className="-mx-1 max-h-[188px] overflow-y-auto px-1">
                        <PickRow icon={<Heart size={14} strokeWidth={0} fill="currentColor" />} name="Liked Songs" meta="Your saved songs" onPick={() => setLink('https://open.spotify.com/collection/tracks')} />
                        {mine === null ? (
                          <p className="px-2 py-2 text-label text-fg-3">Loading your playlists…</p>
                        ) : (
                          mine.map((p) => (
                            <PickRow
                              key={p.id}
                              cover={p.coverUrl}
                              name={p.name}
                              meta={`${p.total != null ? `${p.total} songs` : 'Playlist'}${p.full ? '' : ' · first 100'}`}
                              onPick={() => setLink(`https://open.spotify.com/playlist/${p.id}`)}
                            />
                          ))
                        )}
                      </div>
                    </motion.div>
                  ) : (
                    <motion.div key="hint" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={t.fast} className="mt-3 rounded-[10px] bg-ink/[0.04] px-3 py-2.5 text-label leading-[18px] text-fg-2">
                      YouTube and SoundCloud songs stream straight away. Spotify songs are found on YouTube for you.
                      {!spotify?.connected && (
                        <>
                          {' '}
                          <button
                            type="button"
                            onClick={() => {
                              createPlaylistDialog.close()
                              openSettings('accounts')
                            }}
                            className="font-medium text-fg underline decoration-ink/30 underline-offset-2 hover:decoration-accent"
                          >
                            Connect Spotify
                          </button>{' '}
                          to import your own playlists in full.
                        </>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="mt-5 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={createPlaylistDialog.close}
              className="h-11 rounded-[12px] bg-ink/[0.06] text-body font-semibold text-fg transition-[background-color,transform] duration-150 hover:bg-ink/[0.1] active:scale-[0.98]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="h-11 rounded-[12px] bg-fg text-body font-semibold text-[var(--color-base)] shadow-[0_1px_2px_rgb(0_0_0/0.2)] transition-[background-color,opacity,transform] duration-150 hover:bg-fg/90 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40"
            >
              {editing ? 'Save' : mode === 'import' ? (preview ? `Import ${preview.tracks.length} ${preview.tracks.length === 1 ? 'song' : 'songs'}` : 'Import') : 'Create'}
            </button>
          </div>
        </form>
      </motion.div>
    </motion.div>
  )
}

function Field({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <label
      className={cn(
        'flex items-center gap-2.5 rounded-[12px] border border-transparent bg-ink/[0.05] px-3.5 transition-[border-color,background-color,box-shadow] duration-150',
        'hover:bg-ink/[0.065] focus-within:border-accent/50 focus-within:bg-ink/[0.065] focus-within:focus-halo',
        className
      )}
    >
      {children}
    </label>
  )
}

function PickRow({ cover, icon, name, meta, onPick }: { cover?: string; icon?: React.ReactNode; name: string; meta: string; onPick: () => void }) {
  return (
    <button type="button" onClick={onPick} className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left transition-colors duration-100 hover:bg-ink/[0.06]">
      <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-[5px] bg-gradient-to-br from-[#5b3fd0] to-[#1d1642] text-white/85">
        {cover ? <img src={cover} alt="" className="size-full object-cover" draggable={false} /> : icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body">{name}</span>
        <span className="block truncate text-meta text-fg-3">{meta}</span>
      </span>
    </button>
  )
}

/** The cover square in Create / Edit: click or drop a picture on it; Remove goes back to the song mosaic. */
function CoverPicker({ src, tracks, onFile, onRemove }: { src?: string; tracks: PlaylistTrack[]; onFile: (f: File) => void; onRemove: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5">
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setOver(false)
          const f = e.dataTransfer.files[0]
          if (f) onFile(f)
        }}
        aria-label="Choose a cover image"
        title="Choose a cover image"
        className={cn(
          'group relative size-[104px] overflow-hidden rounded-md shadow-[0_8px_22px_rgb(0_0_0/0.3)] outline-none ring-1 ring-ink/[0.08] focus-visible:focus-halo',
          over && 'ring-2 ring-accent'
        )}
      >
        <PlaylistCover cover={src} tracks={tracks} className="size-full" />
        <span
          className={cn(
            'absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/55 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100',
            over && 'opacity-100'
          )}
        >
          <ImagePlus size={20} strokeWidth={1.5} />
          <span className="text-meta font-medium">{over ? 'Drop it here' : 'Choose image'}</span>
        </span>
      </button>
      {src && (
        <button type="button" onClick={onRemove} className="text-meta text-fg-3 transition-colors duration-150 hover:text-fg">
          Remove
        </button>
      )}
      <input
        ref={input}
        type="file"
        accept={COVER_ACCEPT}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) onFile(f)
        }}
      />
    </div>
  )
}
