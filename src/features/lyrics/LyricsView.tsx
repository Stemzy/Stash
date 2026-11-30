import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { animate, motion, useMotionValue, type MotionValue } from 'motion/react'
import { activeLine, lineProgress, type LyricLine, type Lyrics } from '@shared/lyrics'
import { cn } from '@/shared/lib/format'
import { player, playbackTime } from '@/features/player/model'

// Lyrics beside the player in Now Playing.
//
// One positioning model: every row has its own vertical position (a motion value),
// set from the rows' measured heights and a single "scroll" number. Nothing else
// moves the lyrics (no native scrolling, no moving parent).
//   • Start of a song: scroll stays 0, so the first lines sit near the top and the
//     highlight walks down them.
//   • Once the line being sung reaches the anchor (about a third of the way down),
//     scroll follows it, and stops before the end would leave the view empty.
//   • When the line changes, each row springs to its new place; rows further down
//     start a few tens of milliseconds later, so a soft wave runs down the list.
//   • A row already moving is retargeted from where it is (no restart). A jump of
//     more than a couple of lines (seeking) moves everything at once, quickly.
//   • Scrolling with the wheel moves the same scroll number; following resumes
//     a few seconds later, or at once with "Back to current line".
// The audio element's clock is the only clock; the motion is presentation only.

/** Tuning (see also the typography in Row). */
export const LYRICS_MOTION = {
  /** Where the line being sung settles, as a share of the lyrics area's height. */
  anchor: 0.34,
  /** Where the first line starts at the beginning of a song. */
  firstLine: 0.1,
  /** Following stops this far before the end (share of height left showing). */
  endReserve: 0.55,
  // Close to critically damped: glides in about half a second, no visible overshoot.
  spring: { stiffness: 220, damping: 29, mass: 0.85, restDelta: 0.5, restSpeed: 4 },
  /** Delay between neighbouring rows, and the most any row waits (seconds). */
  stagger: 0.035,
  maxDelay: 0.16,
  /** A jump of more lines than this is a seek: everything moves at once, faster. */
  jumpLines: 2,
  seekSpring: { stiffness: 320, damping: 38, mass: 0.8, restDelta: 0.5, restSpeed: 4 },
  /** After you scroll the lyrics yourself, they stay put this long (ms). */
  holdMs: 4000,
  /** Highlight a touch early: it reads as "on time". */
  lead: 0.15
}

export function LyricsView({ lyrics, audioDuration }: { lyrics: Lyrics; audioDuration: number }) {
  // Timing made for a different length of recording would drift: show it as plain text instead.
  const fits = !audioDuration || !lyrics.durationSec || Math.abs(audioDuration - lyrics.durationSec) <= 4
  const lines = useMemo(() => {
    if (!lyrics.synced || !fits) return null
    const l = lyrics.synced
    // A long intro gets a "♪" line so there's something to look at.
    return l[0] && l[0].t > 4 && l[0].text ? [{ t: 0, text: '' }, ...l] : l
  }, [lyrics, fits])
  if (!lines) return <PlainLyrics text={lyrics.plain ?? ''} />
  return <SyncedLyrics lines={lines} />
}

interface RowHandle {
  el: HTMLDivElement
  y: MotionValue<number>
}

function SyncedLyrics({ lines }: { lines: LyricLine[] }) {
  const view = useRef<HTMLDivElement>(null)
  const rows = useRef<(RowHandle | null)[]>([])
  const heights = useRef<number[]>([])
  const [active, setActive] = useState(-1)
  const activeRef = useRef(-1)
  const scrollNow = useRef(0)
  const manual = useRef<{ until: number } | null>(null)
  const [isManual, setManual] = useState(false)
  const [ready, setReady] = useState(false)
  const laidOut = useRef(false)
  const reduce = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, [])
  const M = LYRICS_MOTION

  // ---- the shared layout model ----------------------------------------------------
  const layout = useCallback(
    (reason: 'init' | 'resize' | 'line' | 'seek' | 'manual' | 'resume') => {
      const box = view.current
      if (!box) return
      const H = box.clientHeight
      const tops: number[] = []
      let y = H * M.firstLine
      for (let i = 0; i < lines.length + 1; i++) {
        tops.push(y)
        y += heights.current[i] ?? 0
      }
      const total = y
      const maxScroll = Math.max(0, total - H * M.endReserve)
      const a = activeRef.current
      const follow = a < 0 ? 0 : Math.min(maxScroll, Math.max(0, tops[a]! - H * M.anchor))
      const scroll = manual.current ? Math.min(maxScroll, Math.max(0, scrollNow.current)) : follow
      scrollNow.current = scroll

      // Lines coming faster than the glide settles: everything retargets together from where it is
      // (a stagger then would let a lower row overtake the one above it).
      const busy = rows.current.some((r) => r?.y.isAnimating())
      const ar = rows.current[Math.max(0, a)]
      const down = !!ar && tops[Math.max(0, a)]! - scroll > ar.y.get()
      rows.current.forEach((r, i) => {
        if (!r) return
        const target = tops[i]! - scroll
        const now = r.y.get()
        // Far out of sight: just place it (long songs don't animate hundreds of rows).
        const offscreen = (now < -2 * H || now > 3 * H) && (target < -2 * H || target > 3 * H)
        if (reason === 'init' || reason === 'resize' || reduce || offscreen) {
          r.y.stop()
          r.y.set(target)
          return
        }
        if (Math.abs(now - target) < 0.5 && !r.y.isAnimating()) return
        if (reason === 'seek' || reason === 'manual') {
          void animate(r.y, target, { type: 'spring', ...M.seekSpring })
          return
        }
        if (reason === 'resume') {
          void animate(r.y, target, { type: 'spring', ...M.spring })
          return
        }
        // The wave runs in the direction of travel: moving up (the usual), rows above the line being sung
        // go first and each one further down a little later; moving down (a small step back), the reverse.
        const step = down ? a + 2 - i : i - (a - 2)
        const delay = busy ? 0 : Math.min(M.maxDelay, Math.max(0, step * M.stagger))
        void animate(r.y, target, { type: 'spring', ...M.spring, delay })
      })
      if (!laidOut.current) {
        laidOut.current = true
        setReady(true)
      }
    },
    [lines, reduce, M]
  )

  // Measure rows (their real heights: long lines wrap) and lay out again when they change.
  useLayoutEffect(() => {
    let raf = 0
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const i = Number((e.target as HTMLElement).dataset.row)
        if (Number.isInteger(i)) heights.current[i] = (e.target as HTMLElement).offsetHeight
      }
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => layout(laidOut.current ? 'resize' : 'init'))
    })
    rows.current.forEach((r) => r && ro.observe(r.el))
    if (view.current) ro.observe(view.current)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [lines, layout])

  // Every frame: which line (from the audio clock), and how far through it.
  useEffect(() => {
    let raf = 0
    let words: HTMLElement[] = []
    let wordsFor = -2
    const tick = () => {
      const t = playbackTime() + M.lead
      const i = activeLine(lines, t)
      if (i !== activeRef.current) {
        const jump = Math.abs(i - activeRef.current) > M.jumpLines
        activeRef.current = i
        setActive(i)
        if (!manual.current) layout(jump ? 'seek' : 'line')
      }
      if (manual.current && Date.now() > manual.current.until) {
        manual.current = null
        setManual(false)
        layout('resume')
      }
      if (i >= 0 && lines[i]!.text) {
        if (wordsFor !== i) {
          words = Array.from(view.current?.querySelectorAll<HTMLElement>(`[data-line="${i}"] [data-w]`) ?? [])
          wordsFor = words.length ? i : -2
        }
        const p = lineProgress(lines[i]!, lines[i + 1], t)
        words.forEach((el, w) => el.style.setProperty('--p', w < p.word ? '120%' : w > p.word ? '-10%' : `${Math.round(p.frac * 116) - 8}%`))
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [lines, layout, M])

  // Your own scrolling moves the same scroll number (it never fights the follow logic).
  const onWheel = (e: React.WheelEvent) => {
    const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY
    scrollNow.current += dy
    manual.current = { until: Date.now() + M.holdMs }
    if (!isManual) setManual(true)
    layout('manual')
  }
  const backToNow = () => {
    manual.current = null
    setManual(false)
    layout('resume')
  }
  const register = useCallback((i: number, h: RowHandle | null) => {
    rows.current[i] = h
  }, [])
  const seek = useCallback((t: number) => {
    manual.current = null
    setManual(false)
    player.seek(t)
  }, [])

  return (
    <div ref={view} onWheel={onWheel} className={cn('lyrics-view relative h-full overflow-hidden transition-opacity duration-300', ready ? 'opacity-100' : 'opacity-0')} aria-label="Lyrics">
      {lines.map((l, i) => (
        <Row key={i} index={i} line={l} state={i === active ? 'now' : i < active ? 'past' : 'next'} distance={active < 0 ? i : Math.abs(i - active)} register={register} onSeek={seek} />
      ))}
      <Credit index={lines.length} register={register} />
      {isManual && (
        <button
          onClick={backToNow}
          className="glass absolute bottom-[12%] left-0 z-10 rounded-full border border-ink/[0.12] bg-ink/[0.08] px-3.5 py-1.5 text-label font-medium text-fg-2 transition-colors duration-150 hover:bg-ink/[0.14] hover:text-fg"
        >
          Back to current line
        </button>
      )}
    </div>
  )
}

const Row = memo(function Row({
  index,
  line,
  state,
  distance,
  register,
  onSeek
}: {
  index: number
  line: LyricLine
  state: 'now' | 'past' | 'next'
  distance: number
  register: (i: number, h: RowHandle | null) => void
  onSeek: (t: number) => void
}) {
  const y = useMotionValue(0)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    register(index, { el: ref.current!, y })
    return () => register(index, null)
  }, [index, register, y])
  const words = useMemo(() => line.words?.map((w) => w.text.trim()).filter(Boolean) ?? line.text.split(' ').filter(Boolean), [line])
  // Far-off lines fade back gradually (the viewport mask does the edges).
  const far = state !== 'now' && distance > 3 ? Math.max(0.45, 1 - (distance - 3) * 0.1) : 1
  return (
    <motion.div ref={ref} data-row={index} style={{ y, opacity: far }} className="absolute inset-x-0 top-0 py-[0.6em] text-[clamp(21px,1.75vw,38px)] leading-[1.32]">
      <button
        data-line={index}
        onClick={() => onSeek(line.t)}
        title="Play from here"
        className={cn(
          'block max-w-full text-left font-semibold tracking-[-0.005em] transition-colors duration-500 ease-out',
          !line.text ? 'text-fg/40' : state === 'now' ? 'text-fg' : state === 'past' ? 'text-fg/30 hover:text-fg/55' : 'text-fg/45 hover:text-fg/65'
        )}
        aria-label={line.text ? undefined : 'Instrumental'}
      >
        {!line.text ? (
          <span className={cn('inline-block', state === 'now' && 'lyric-break-on text-fg')}>♪</span>
        ) : state === 'now' ? (
          // The line being sung: each word fills in (from word timings when the lyrics have them; otherwise an
          // estimate spread over the line — cosmetic only, the line itself is exactly on time).
          words.map((w, i) => (
            <span key={i}>
              <span data-w className="lyric-word">
                {w}
              </span>
              {i < words.length - 1 ? ' ' : ''}
            </span>
          ))
        ) : (
          line.text
        )}
      </button>
    </motion.div>
  )
})

function Credit({ index, register }: { index: number; register: (i: number, h: RowHandle | null) => void }) {
  const y = useMotionValue(0)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    register(index, { el: ref.current!, y })
    return () => register(index, null)
  }, [index, register, y])
  return (
    <motion.div ref={ref} data-row={index} style={{ y }} className="absolute inset-x-0 top-0 pt-8 text-meta text-fg-3">
      Lyrics from LRCLIB
    </motion.div>
  )
}

function PlainLyrics({ text }: { text: string }) {
  return (
    <div className="lyrics-scroll h-full overflow-y-auto pb-[30vh] pr-6 pt-[10%]" aria-label="Lyrics">
      <p className="mb-5 text-label text-fg-3">These lyrics aren’t synced to the song.</p>
      <p className="whitespace-pre-line text-[clamp(18px,1.45vw,28px)] font-semibold leading-[1.55] text-fg/70">{text}</p>
      <p className="mt-10 text-meta text-fg-3">Lyrics from LRCLIB</p>
    </div>
  )
}
