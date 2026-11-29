import { memo, type ReactNode } from 'react'
import { AudioLines, Music2, Pause, Play } from 'lucide-react'
import { cn, formatDuration } from '@/shared/lib/format'
import { Badge } from '@/shared/ui/Feedback'

export interface TrackRowData {
  key: string
  title: string
  artist?: string
  durationSec?: number
  artworkUrl?: string
  /** Small grey label before the length (e.g. MP3). */
  tag?: string
}

/**
 * One song in a list: number (play on hover), cover, title and artist, length,
 * and an actions slot that appears on hover. Used by the Music list and by
 * playlists, so both look and behave the same.
 */
export const TrackRow = memo(TrackRowView, (a, b) =>
  // Redraw only when what this row shows changes (the click handlers are re-made on every render).
  a.track.key === b.track.key &&
  a.track.title === b.track.title &&
  a.track.artist === b.track.artist &&
  a.track.artworkUrl === b.track.artworkUrl &&
  a.track.durationSec === b.track.durationSec &&
  a.index === b.index &&
  a.isCurrent === b.isCurrent &&
  (a.isCurrent ? a.playing === b.playing : true) &&
  a.unavailable === b.unavailable &&
  a.actionsWidth === b.actionsWidth &&
  a.rowVersion === b.rowVersion
)

function TrackRowView({
  track,
  index,
  isCurrent,
  playing,
  unavailable,
  onPlay,
  actions,
  actionsWidth = 88,
  persistentActions,
  onHover
}: {
  track: TrackRowData
  index: number
  isCurrent: boolean
  playing: boolean
  /** Can't be played right now: shown faded, with this reason under the title (true = "File missing"). */
  unavailable?: boolean | string
  /** Play this song (or pause/resume if it's the current one). */
  onPlay: () => void
  actions?: ReactNode
  actionsWidth?: number
  /** Always-visible bits before the hover actions (e.g. a filled heart). */
  persistentActions?: ReactNode
  /** Called once the pointer rests on the row (used to get streamed songs ready). */
  onHover?: () => void
  /** Anything else the actions depend on (e.g. liked or not); a change redraws the row. */
  rowVersion?: string
}) {
  const playingThis = isCurrent && playing
  return (
    <div
      onDoubleClick={() => !unavailable && onPlay()}
      onMouseEnter={onHover}
      aria-current={isCurrent || undefined}
      title={unavailable === true ? 'This song’s file is missing. It may have been moved or deleted.' : undefined}
      className={cn(
        'group/row -mx-3 flex items-center gap-3.5 rounded-sm px-3 py-2.5 transition-colors duration-150',
        isCurrent ? 'bg-accent/[0.07]' : 'hover:bg-ink/[0.035]',
        // Hairline separators, hidden next to a highlighted row.
        'relative after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-line after:transition-opacity after:duration-150 last:after:opacity-0',
        'hover:after:opacity-0 [&:has(+[aria-current])]:after:opacity-0 [&:has(+*:hover)]:after:opacity-0',
        isCurrent && 'after:opacity-0'
      )}
    >
      {/* Number → play on hover; the current song shows a small accent indicator. */}
      <button
        onClick={onPlay}
        disabled={!!unavailable}
        aria-label={playingThis ? `Pause ${track.title}` : `Play ${track.title}`}
        className="relative flex size-6 shrink-0 items-center justify-center rounded-full text-fg-3 transition-colors duration-150 hover:bg-ink/[0.08] hover:text-fg disabled:pointer-events-none"
      >
        <span className={cn('tabular text-label transition-opacity duration-150', !unavailable && 'group-hover/row:opacity-0', isCurrent && 'opacity-0')}>{index + 1}</span>
        <span
          className={cn(
            'absolute inset-0 flex items-center justify-center transition-opacity duration-150',
            isCurrent ? 'text-accent opacity-100 group-hover/row:opacity-0' : 'opacity-0'
          )}
        >
          {playingThis ? <AudioLines size={15} strokeWidth={1.75} /> : <Pause size={12} strokeWidth={0} fill="currentColor" />}
        </span>
        {!unavailable && (
          <span className="absolute inset-0 flex items-center justify-center text-fg opacity-0 transition-opacity duration-150 group-hover/row:opacity-100">
            {playingThis ? <Pause size={12} strokeWidth={0} fill="currentColor" /> : <Play size={12} strokeWidth={0} fill="currentColor" className="translate-x-px" />}
          </span>
        )}
      </button>

      <button
        onClick={onPlay}
        disabled={!!unavailable}
        tabIndex={-1}
        aria-hidden
        className={cn('relative size-10 shrink-0 overflow-hidden rounded-sm bg-gradient-to-br from-ink/[0.07] to-ink/[0.02]', unavailable && 'opacity-40 grayscale')}
      >
        {track.artworkUrl ? (
          <img src={track.artworkUrl} alt="" className="size-full object-cover" draggable={false} />
        ) : (
          <span className="flex size-full items-center justify-center text-fg-3">
            <Music2 size={15} strokeWidth={1.5} />
          </span>
        )}
        <span className="pointer-events-none absolute inset-0 rounded-sm ring-1 ring-inset ring-ink/[0.08]" />
      </button>

      <div className={cn('min-w-0 flex-1', unavailable && 'opacity-45')}>
        <p className={cn('truncate text-body font-medium transition-colors duration-150', isCurrent ? 'text-accent' : 'text-fg')} title={track.title}>
          {track.title}
        </p>
        <p className="mt-0.5 truncate text-label text-fg-2">{unavailable ? (unavailable === true ? 'File missing' : unavailable) : track.artist}</p>
      </div>

      {persistentActions}
      {track.tag && (
        <span className="w-12 shrink-0 text-right">
          <Badge className="border-transparent bg-ink/[0.045] text-fg-3">{track.tag}</Badge>
        </span>
      )}
      <span className={cn('tabular w-11 shrink-0 text-right text-label', isCurrent ? 'text-fg-2' : 'text-fg-3')}>{formatDuration(track.durationSec)}</span>
      {/* Fixed-width slot, so revealing the actions never moves the columns. */}
      <div
        style={{ width: actionsWidth }}
        className="flex shrink-0 justify-end opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/row:opacity-100 [&:has([data-open])]:opacity-100"
      >
        {actions}
      </div>
    </div>
  )
}
