import { DiscordAccount } from '@/features/accounts/discord'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Database, Gauge, Pencil, Plus, UserRound, Download, Info, Palette, Play, Search, Volume2, Wrench, X } from 'lucide-react'
import { playSound, type SoundName } from '@/features/sounds/sounds'
import { runSplash } from '@/app/splash'
import type { ToolStatus } from '@shared/types/media'
import { api, isElectron } from '@/shared/api'
import { createStore, useStore } from '@/shared/lib/store'
import { cn } from '@/shared/lib/format'
import { t } from '@/shared/lib/motion'
import { useSettings, updateSettings, intensityFor, settingsStore, CACHE_SIZES, type BackdropStyle, type PlaybackSettings, type PrepMode } from '@/entities/settings/model'
import type { PrepDiagnostics } from '@shared/types/playback'
import { THEMES, THEME_ORDER, type ThemeDef, type ThemeId } from '@/entities/settings/themes'
import { getTheme, useCustomThemes } from '@/entities/settings/customThemes'
import { themeIdFor } from '@/entities/settings/themeBuild'
import { ThemeMaker, closeThemeMaker, openThemeMaker, useThemeMaker } from '@/widgets/ThemeMaker'
import { SpotifyAccount } from '@/features/accounts/spotify'
import { Scrubber } from '@/shared/ui/Scrubber'
import { jobActions, useJobs, isActive } from '@/entities/job/model'
import { DestinationPicker } from '@/widgets/DownloadControls'
import { Button } from '@/shared/ui/Button'
import { Badge } from '@/shared/ui/Feedback'
import { SegmentedControl } from '@/shared/ui/SegmentedControl'
import { Select } from '@/shared/ui/Select'
import { Switch } from '@/shared/ui/Switch'
import { notify } from '@/shared/ui/toast'
import { appUpdateActions, useAppUpdate, useUpdates, updatesActions } from '@/entities/updates/model'

// Settings opens as a window over the app: the app behind is blurred and
// dimmed, the panel itself is semi-transparent. Sections on the left, a search
// box that finds any setting, and the chosen section on the right.

type SectionId = 'appearance' | 'sounds' | 'playback' | 'downloads' | 'tools' | 'accounts' | 'data' | 'about'

export const settingsUi = createStore<{ open: boolean; section: SectionId }>({ open: false, section: 'appearance' })
export const useSettingsUi = () => useStore(settingsUi)
export const openSettings = (section?: SectionId) => settingsUi.set((s) => ({ open: true, section: section ?? s.section }))
export const closeSettings = () => {
  closeThemeMaker()
  settingsUi.set((s) => ({ ...s, open: false }))
}

const SECTIONS: { group: string; items: { id: SectionId; label: string; subtitle: string; icon: ReactNode }[] }[] = [
  {
    group: 'Interface',
    items: [
      { id: 'appearance', label: 'Appearance', subtitle: 'Theme, background and motion.', icon: <Palette size={15} strokeWidth={1.5} /> },
      { id: 'sounds', label: 'Sounds', subtitle: 'Little chimes and clicks, 2000s style.', icon: <Volume2 size={15} strokeWidth={1.5} /> },
      { id: 'playback', label: 'Playback', subtitle: 'Imported playlists: getting songs ready before you press play.', icon: <Gauge size={15} strokeWidth={1.5} /> }
    ]
  },
  {
    group: 'Downloads',
    items: [
      { id: 'downloads', label: 'Downloads', subtitle: 'Where files go and how many download at once.', icon: <Download size={15} strokeWidth={1.5} /> },
      { id: 'tools', label: 'Media tools', subtitle: 'yt-dlp, FFmpeg, FFprobe and Deno.', icon: <Wrench size={15} strokeWidth={1.5} /> }
    ]
  },
  {
    group: 'Application',
    items: [
      { id: 'accounts', label: 'Accounts', subtitle: 'Connect music services to import playlists, and Discord to show what you’re listening to.', icon: <UserRound size={15} strokeWidth={1.5} /> },
      { id: 'data', label: 'Storage & data', subtitle: 'History and what the app keeps on disk.', icon: <Database size={15} strokeWidth={1.5} /> },
      { id: 'about', label: 'About', subtitle: 'Version and responsible use.', icon: <Info size={15} strokeWidth={1.5} /> }
    ]
  }
]
const ALL = SECTIONS.flatMap((g) => g.items)

/** One setting: title + description on the left, its control on the right. */
interface RowDef {
  section: SectionId
  title: string
  body?: string
  /** Extra words that should find this row in search. */
  keywords?: string
  control: ReactNode
  /** Wide controls (folder pickers) go under the text instead of beside it. */
  stacked?: boolean
}

function Row({ row }: { row: RowDef }) {
  return (
    <div className={cn('min-h-[60px] px-4 py-3.5', row.stacked ? 'flex flex-col gap-2.5' : 'flex items-center justify-between gap-8')}>
      <div className="min-w-0 max-w-[460px]">
        <p className="text-body font-medium text-fg">{row.title}</p>
        {row.body && <p className="mt-1 text-label leading-[17px] text-fg-2">{row.body}</p>}
      </div>
      {row.control && <div className={cn(row.stacked ? 'w-full' : 'flex shrink-0 items-center justify-end')}>{row.control}</div>}
    </div>
  )
}

/** A group of settings: one quiet surface, hairline dividers between rows. */
function Card({ rows }: { rows: RowDef[] }) {
  return (
    <div className="divide-y divide-ink/[0.055] rounded-md border border-ink/[0.07] bg-[var(--card-bg)] shadow-[inset_0_1px_0_var(--glass-highlight)]">
      {rows.map((r) => (
        <Row key={r.title} row={r} />
      ))}
    </div>
  )
}

/** Status pill with a dot, matching the download status badges. */
function Status({ tone, children }: { tone: 'success' | 'warning' | 'danger'; children: ReactNode }) {
  return (
    <Badge tone={tone} className="gap-1.5 border-transparent bg-ink/[0.04] pl-1.5 pr-2">
      <span aria-hidden className={cn('size-1.5 rounded-full', { success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger' }[tone])} />
      {children}
    </Badge>
  )
}

export function SettingsModal() {
  const { open, section } = useSettingsUi()
  const maker = useThemeMaker()
  const s = useSettings()
  const upd = useUpdates()
  const appUpd = useAppUpdate()
  const [appChecking, setAppChecking] = useState(false)
  const [updChecking, setUpdChecking] = useState(false)
  const historyCount = useJobs().filter((j) => !isActive(j)).length
  const [query, setQuery] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  // Media tools status, loaded when the window opens.
  const [tools, setTools] = useState<ToolStatus[] | null>(null)
  const [checking, setChecking] = useState(false)
  const loadTools = useCallback(async (refresh: boolean) => {
    setChecking(true)
    setTools(await api.system.toolsStatus(refresh))
    setChecking(false)
  }, [])
  useEffect(() => {
    if (open) {
      void loadTools(false)
      setQuery('')
      window.setTimeout(() => searchRef.current?.focus(), 50)
    }
  }, [open, loadTools])

  // Esc closes (unless a dropdown inside handled it first).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) closeSettings()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const toolInfo: Record<ToolStatus['name'], string> = {
    'yt-dlp': 'Reads links and downloads media.',
    ffmpeg: 'Merges video and audio, converts audio formats.',
    ffprobe: 'Checks downloaded and finished files.',
    deno: 'Optional. yt-dlp needs it for full YouTube support.'
  }
  const missing = tools?.some((x) => !x.ok && !x.optional)

  const rows: RowDef[] = useMemo(
    () => [
      {
        section: 'appearance',
        title: 'Theme',
        body: 'Changes the whole app. The artwork background adapts to each theme. Make your own with New theme.',
        keywords: 'theme dark light night pink ocean blue colour color mode appearance maker custom create own share code',
        stacked: true,
        control: <ThemePicker value={s.theme} onChange={(theme) => updateSettings({ theme })} />
      },
      {
        section: 'appearance',
        title: 'Artwork accent',
        body: "While a song plays, highlights, sliders and buttons take a colour from its cover. Grey covers keep the theme's colour.",
        keywords: 'album art cover colour color accent dynamic match song theme highlight',
        control: <Switch ariaLabel="Artwork accent" checked={s.artworkAccent} onChange={(artworkAccent) => updateSettings({ artworkAccent })} />
      },
      {
        section: 'appearance',
        title: 'Background',
        body: 'Tints Videos, Music and Library with the current thumbnail.',
        keywords: 'blur glow artwork theme color colour',
        control: (
          <SegmentedControl<BackdropStyle>
            ariaLabel="Background style"
            size="sm"
            value={s.backdrop}
            onChange={(backdrop) => updateSettings({ backdrop })}
            options={[
              { value: 'blur', label: 'Blurred artwork' },
              { value: 'glow', label: 'Color glow' },
              { value: 'off', label: 'Off' }
            ]}
          />
        )
      },
      {
        section: 'appearance',
        title: 'Background illustration',
        body: 'A very faint drawing behind the whole app. It takes on the colours of the current theme.',
        keywords: 'wallpaper art image drawing lily ambient 2000s',
        control: <Switch ariaLabel="Background illustration" checked={s.backgroundArt} onChange={(backgroundArt) => updateSettings({ backgroundArt })} />
      },
      {
        section: 'appearance',
        title: 'Moving background',
        body: 'The ambient light slowly orbits behind the app. In the Library it also pulses with the beat while music or a video plays. Works even if Windows animations are off.',
        keywords: 'animation motion live ambient beat pulse immersive',
        control: <Switch ariaLabel="Moving background" checked={s.liveBackdrop} onChange={(liveBackdrop) => updateSettings({ liveBackdrop })} />
      },
      {
        section: 'appearance',
        title: 'Ambient intensity',
        body:
          s.backdrop === 'off'
            ? 'Background is off, so no artwork lighting is shown.'
            : `How strongly the artwork colours the background in ${getTheme(s.theme).name}. Saved for each theme.`,
        keywords: 'strength ambient artwork glow amount',
        control: (
          <IntensitySlider
            value={intensityFor(s, s.theme)}
            fallback={getTheme(s.theme).ambient.defaultIntensity}
            disabled={s.backdrop === 'off'}
            onChange={(v) => updateSettings({ ambientIntensity: { ...s.ambientIntensity, [s.theme]: v } })}
          />
        )
      },
      {
        section: 'sounds',
        title: 'Download sounds',
        body: 'A soft chime when a download finishes, a tiny blip when one starts, and a low tone if one fails.',
        keywords: 'sound audio chime notification ding finish complete',
        control: (
          <div className="flex items-center gap-2">
            <PreviewButton names={['start', 'done']} label="Preview download sounds" />
            <Switch ariaLabel="Download sounds" checked={s.sounds.downloads} onChange={(downloads) => updateSettings({ sounds: { ...s.sounds, downloads } })} />
          </div>
        )
      },
      {
        section: 'sounds',
        title: 'Click sounds',
        body: 'A quiet tick when you click buttons, tabs and switches, like an old click wheel.',
        keywords: 'sound click tick ipod button feedback',
        control: (
          <div className="flex items-center gap-2">
            <PreviewButton names={['click']} label="Preview click sound" />
            <Switch ariaLabel="Click sounds" checked={s.sounds.clicks} onChange={(clicks) => updateSettings({ sounds: { ...s.sounds, clicks } })} />
          </div>
        )
      },
      {
        section: 'sounds',
        title: 'Startup animation',
        body: 'When Stash opens, the icon pops in, gets punched and flies off into the distance.',
        keywords: 'startup launch open splash intro animation icon punch',
        control: (
          <div className="flex items-center gap-2">
            <button
              aria-label="Play the startup animation"
              title="Play the startup animation"
              data-no-click-sound
              onClick={() => void runSplash(true)}
              className="flex size-8 items-center justify-center rounded-sm text-fg-3 transition-colors duration-150 hover:bg-ink/[0.07] hover:text-fg"
            >
              <Play size={14} strokeWidth={1.75} />
            </button>
            <Switch ariaLabel="Startup animation" checked={s.startupAnimation} onChange={(startupAnimation) => updateSettings({ startupAnimation })} />
          </div>
        )
      },
      {
        section: 'sounds',
        title: 'Startup sound',
        body: s.startupAnimation ? 'The swoosh and the punch that go with the startup animation.' : 'Plays with the startup animation (which is off).',
        keywords: 'sound startup launch open splash whoosh intro',
        control: <Switch ariaLabel="Startup sound" checked={s.sounds.startup} onChange={(startup) => updateSettings({ sounds: { ...s.sounds, startup } })} />
      },
      {
        section: 'sounds',
        title: 'Sound volume',
        body: "Only Stash's own sounds. Downloads and the player aren't affected.",
        keywords: 'sound volume loud quiet',
        control: (
          <div className="flex w-[220px] items-center gap-3">
            <Scrubber
              value={s.sounds.volume}
              max={100}
              step={5}
              ariaLabel="Sound volume"
              className="flex-1"
              onChange={(v) => updateSettings({ sounds: { ...s.sounds, volume: Math.round(v) } })}
              onCommit={(v) => {
                updateSettings({ sounds: { ...s.sounds, volume: Math.round(v) } })
                playSound('done', true)
              }}
            />
            <span className="tabular w-8 shrink-0 text-right text-label text-fg-2">{s.sounds.volume}</span>
          </div>
        )
      },
      {
        section: 'downloads',
        title: 'Video folder',
        body: 'Where video downloads are saved. Starts as your Downloads folder.',
        keywords: 'destination path location save',
        stacked: true,
        control: <DestinationPicker path={s.folders.videos} onChange={(videos) => updateSettings({ folders: { ...s.folders, videos } })} />
      },
      {
        section: 'downloads',
        title: 'Music folder',
        body: 'Where audio downloads are saved. Starts as your Downloads folder.',
        keywords: 'destination path location save',
        stacked: true,
        control: <DestinationPicker path={s.folders.music} onChange={(music) => updateSettings({ folders: { ...s.folders, music } })} />
      },
      {
        section: 'downloads',
        title: 'Downloads at the same time',
        body: 'The rest wait in the queue.',
        keywords: 'concurrency parallel simultaneous queue limit',
        control: (
          <Select
            ariaLabel="Downloads at the same time"
            className="w-[120px]"
            value={s.concurrency}
            onChange={(concurrency) => updateSettings({ concurrency })}
            options={[1, 2, 3, 4].map((n) => ({ value: n, label: String(n), hint: n === 2 ? 'Default' : undefined }))}
          />
        )
      },
      ...(!isElectron
        ? [{ section: 'tools' as const, title: 'Media tools', body: 'Only available in the desktop app.', control: <Badge>Browser preview</Badge> }]
        : (tools ?? []).map((x): RowDef => ({
            section: 'tools',
            title: x.name === 'yt-dlp' ? 'yt-dlp' : x.name === 'ffmpeg' ? 'FFmpeg' : x.name === 'ffprobe' ? 'FFprobe' : 'Deno',
            body: toolInfo[x.name],
            keywords: 'binaries version update',
            control: x.ok ? (
              <Status tone="success">Ready · {x.version}</Status>
            ) : (
              <Status tone={x.optional ? 'warning' : 'danger'}>{x.optional ? 'Not installed' : 'Missing'}</Status>
            )
          }))),
      ...(isElectron
        ? [
            {
              section: 'tools' as const,
              title: 'Keep tools up to date',
              body: 'Automatically installs new versions of yt-dlp, Deno and FFmpeg from their official GitHub pages. Each one is checked before use, and downloads in progress are never interrupted.',
              keywords: 'update auto automatic upgrade yt-dlp ffmpeg deno latest version',
              control: <Switch ariaLabel="Keep tools up to date" checked={upd.state?.auto === true} onChange={(on) => void updatesActions.setAuto(on)} />
            },
            {
              section: 'tools' as const,
              title: 'Check for updates',
              body: updateSummary(upd.state),
              keywords: 'update upgrade latest version check now',
              control: (
                <Button
                  size="sm"
                  loading={updChecking || upd.progress.phase !== 'idle'}
                  onClick={async () => {
                    setUpdChecking(true)
                    const st = await updatesActions.checkNow()
                    setUpdChecking(false)
                    await loadTools(true)
                    const l = st.last
                    if (l && !l.updated.length && !l.error) notify(l.checkError ? { tone: 'error', title: "Couldn't check for updates", body: 'Check your internet connection and try again.' } : { tone: 'success', title: 'Everything is up to date' })
                  }}
                >
                  Check now
                </Button>
              )
            },
            {
              section: 'tools' as const,
              title: missing ? 'Some tools are missing' : 'Check again',
              body: missing
                ? 'Run npm run fetch-binaries in the project folder, then check again.'
                : 'Re-check after updating the tools with npm run fetch-binaries.',
              keywords: 'refresh binaries',
              control: (
                <Button size="sm" loading={checking} onClick={() => void loadTools(true)}>
                  Check again
                </Button>
              )
            }
          ]
        : []),
      {
        section: 'data',
        title: 'Download history',
        body: `${historyCount} ${historyCount === 1 ? 'entry' : 'entries'}. Clearing keeps the files on disk.`,
        keywords: 'clear history storage',
        control: (
          <Button
            variant="danger"
            size="sm"
            disabled={historyCount === 0}
            onClick={() => {
              jobActions.clearHistory()
              notify({ tone: 'success', title: 'History cleared' })
            }}
          >
            Clear history
          </Button>
        )
      },
      {
        section: 'data',
        title: 'Where data is kept',
        body: 'Queue, history and thumbnails: %APPDATA%\\Stash. Partial downloads: %TEMP%\\Stash (cleaned automatically).',
        keywords: 'appdata temp folder location storage cache',
        control: null
      },
      {
        section: 'playback',
        title: 'Lyrics',
        body: 'Shows time-synced lyrics in Now Playing when LRCLIB has them. Sends the song’s title, artist and length to lrclib.net.',
        keywords: 'lyrics karaoke words sing along synced lrclib text',
        control: <Switch ariaLabel="Lyrics" checked={s.lyrics} onChange={(lyrics) => updateSettings({ lyrics })} />
      },
      {
        section: 'playback',
        title: 'Smart preparation',
        body: 'Checks songs and gets them ready in the background, so they start quickly. Uses a little internet while you browse.',
        keywords: 'smart preparation prefetch preload background ready instant fast playlist stream',
        control: <Switch ariaLabel="Smart preparation" checked={s.playback.smart} onChange={(smart) => setPlayback({ smart })} />
      },
      {
        section: 'playback',
        title: 'Prepare playlists on import',
        body: 'Checks every song of a new playlist, so ones that won’t play are found (and swapped) early.',
        keywords: 'import check validate verify playlist',
        control: <Switch ariaLabel="Prepare playlists on import" checked={s.playback.onImport} onChange={(onImport) => setPlayback({ onImport })} />
      },
      {
        section: 'playback',
        title: 'Prepare active playlist automatically',
        body: 'Gets every song of the playlist you open ready: songs on screen first, then ones you play often, then the rest.',
        keywords: 'open active playlist random access prepare automatic',
        control: <Switch ariaLabel="Prepare active playlist automatically" checked={s.playback.onOpen} onChange={(onOpen) => setPlayback({ onOpen })} />
      },
      {
        section: 'playback',
        title: 'Preparation mode',
        body:
          s.playback.mode === 'efficiency'
            ? 'Efficiency: one or two songs at a time. Least CPU and internet.'
            : s.playback.mode === 'performance'
              ? 'Performance: up to six at a time, for big playlists. Only goes higher while it actually gets faster.'
              : 'Balanced: two to four at a time.',
        keywords: 'preparation mode efficiency balanced performance speed workers concurrency large playlist',
        control: (
          <SegmentedControl<PrepMode>
            ariaLabel="Preparation mode"
            size="sm"
            value={s.playback.mode}
            onChange={(mode) => setPlayback({ mode })}
            options={[
              { value: 'efficiency', label: 'Efficiency' },
              { value: 'balanced', label: 'Balanced' },
              { value: 'performance', label: 'Performance' }
            ]}
          />
        )
      },
      {
        section: 'playback',
        title: 'Adaptive speed',
        body: 'Adds songs at a time only while it measurably helps, and slows down when the site limits requests, playback stalls or your CPU is busy.',
        keywords: 'adaptive concurrency automatic workers throttle rate limit',
        control: <Switch ariaLabel="Adaptive speed" checked={s.playback.adaptive} onChange={(adaptive) => setPlayback({ adaptive })} />
      },
      {
        section: 'playback',
        title: 'Continue preparation while browsing',
        body: 'Keeps getting the playlist ready after you go to another part of Stash.',
        keywords: 'continue browsing background navigate leave',
        control: <Switch ariaLabel="Continue preparation while browsing" checked={s.playback.whileBrowsing} onChange={(whileBrowsing) => setPlayback({ whileBrowsing })} />
      },
      {
        section: 'playback',
        title: 'Pause background preparation',
        body: 'Songs you play still load. What’s already prepared stays prepared.',
        keywords: 'pause stop background preparation bandwidth',
        control: <Switch ariaLabel="Pause background preparation" checked={s.playback.paused} onChange={(paused) => setPlayback({ paused })} />
      },
      {
        section: 'playback',
        title: 'Upcoming songs to get ready',
        body: 'The next one is fetched in full, so it starts at once; the rest are checked.',
        keywords: 'queue lookahead next upcoming prefetch',
        control: (
          <Select
            ariaLabel="Upcoming songs to get ready"
            className="w-[120px]"
            value={s.playback.lookahead}
            onChange={(lookahead) => setPlayback({ lookahead })}
            options={[1, 2, 3, 4, 5].map((n) => ({ value: n, label: String(n), hint: n === 2 ? 'Default' : undefined }))}
          />
        )
      },
      {
        section: 'playback',
        title: 'Keep songs on this PC',
        body: 'Saves the songs of the playlists you play, so they’re ready instantly every time you open Stash (no finding them again). Uses the playback cache below.',
        keywords: 'keep save offline songs restart ready instant storage disk cache always available',
        control: <Switch ariaLabel="Keep songs on this PC" checked={s.playback.keepSongs} onChange={(keepSongs) => setPlayback({ keepSongs })} />
      },
      {
        section: 'playback',
        title: 'Playback cache size',
        body: 'Saved songs are kept here, separate from your downloads. When it’s full, the songs you haven’t played for longest go first (never ones in the playlist you’re using). About 4 MB per song: 2 GB holds roughly 500.',
        keywords: 'cache storage limit size disk space buffer',
        control: (
          <Select
            ariaLabel="Playback cache size"
            className="w-[120px]"
            value={s.playback.cacheMB}
            onChange={(cacheMB) => setPlayback({ cacheMB })}
            options={CACHE_SIZES.map((n) => ({ value: n, label: n >= 1024 ? `${n / 1024} GB` : `${n} MB`, hint: n === 2048 ? 'Default' : undefined }))}
          />
        )
      },
      {
        section: 'playback',
        title: 'Cache in use',
        body: 'Clearing doesn’t touch your downloaded music.',
        keywords: 'cache usage clear empty space',
        control: <CacheUsage />
      },
      ...(import.meta.env.DEV
        ? [
            {
              section: 'playback' as const,
              title: 'Playback timings (development)',
              body: 'Measured this session: how fast songs start, and how much work was saved.',
              keywords: 'timings stats measure debug performance',
              stacked: true,
              control: <PlaybackStatsView />
            },
            {
              section: 'playback' as const,
              title: 'Preparation diagnostics (development)',
              body: 'Workers, throughput and what was reused. Songs appear only as short codes.',
              keywords: 'diagnostics workers throughput queue debug copy',
              stacked: true,
              control: <PrepDiagnosticsView />
            }
          ]
        : []),
      {
        section: 'accounts',
        title: 'Spotify',
        body: 'Import your own Spotify playlists in full, and your Liked Songs. Without an account, pasted Spotify links bring in their first 100 songs.',
        keywords: 'spotify account connect login sign in client id playlist import liked songs premium',
        stacked: true,
        control: <SpotifyAccount />
      },
      {
        section: 'accounts',
        title: 'Discord',
        body: 'Shows “Listening to Stash” on your Discord profile while music plays: the song, artist, cover and a progress bar. Nothing shows while paused. Needs the Discord app open on this PC.',
        keywords: 'discord rich presence status listening activity profile friends',
        stacked: true,
        control: <DiscordAccount />
      },
      {
        section: 'about',
        title: 'Stash',
        body: `Version ${__APP_VERSION__}. Built on yt-dlp, FFmpeg and Electron.`,
        keywords: 'version app',
        control: null
      },
      {
        section: 'about',
        title: 'App updates',
        body:
          appUpd.status.phase === 'unsupported'
            ? 'Stash checks for new versions when it is installed (not while running from the project folder).'
            : appUpd.status.phase === 'ready'
              ? `Stash ${appUpd.status.version} is downloaded and installs when you restart.`
              : 'Stash checks for new versions on its own and asks before downloading anything.',
        keywords: 'update upgrade new version release patch',
        control:
          appUpd.status.phase === 'ready' ? (
            <Button size="sm" variant="primary" onClick={appUpdateActions.install}>
              Restart now
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={appUpd.status.phase === 'unsupported' || appUpd.status.phase === 'downloading'}
              loading={appChecking}
              onClick={async () => {
                setAppChecking(true)
                const st = await appUpdateActions.check()
                setAppChecking(false)
                if (st.phase === 'idle') notify({ tone: 'success', title: 'Stash is up to date', body: `You have the latest version (${st.current}).` })
              }}
            >
              Check for updates
            </Button>
          )
      },
      {
        section: 'about',
        title: 'Responsible use',
        body: 'Only download content you own or have permission to save. Copy-protected (DRM) content is not supported.',
        keywords: 'legal copyright drm',
        control: null
      }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s, upd, updChecking, appUpd, appChecking, historyCount, tools, checking, missing]
  )

  const q = query.trim().toLowerCase()
  const results = q ? rows.filter((r) => `${r.title} ${r.body ?? ''} ${r.keywords ?? ''}`.toLowerCase().includes(q)) : []
  const current = ALL.find((x) => x.id === section)!

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          // The app behind: dimmed and softly blurred.
          className="glass-scrim fixed inset-0 z-[55] flex items-center justify-center p-8"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.16 } }}
          transition={t.panel}
          onMouseDown={(e) => e.target === e.currentTarget && closeSettings()}
        >
          <motion.div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-label="Settings"
            // Fade with a short rise; a hair of scale, no bounce. Reduced motion → fade only.
            initial={{ opacity: 0, y: 8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.99, transition: { duration: 0.14 } }}
            transition={t.panel}
            className="glass-panel flex h-[min(640px,100%)] w-[min(920px,100%)] overflow-hidden rounded-[14px]"
          >
            {/* Sections */}
            <nav aria-label="Settings sections" className="flex w-[232px] shrink-0 flex-col border-r border-ink/[0.06] bg-shade/[0.18] px-3 pb-3 pt-4">
              <label
                className={cn(
                  'group/search mb-5 flex h-8 items-center gap-2 rounded-sm border border-ink/[0.08] bg-ink/[0.04] px-2.5',
                  'transition-[border-color,box-shadow] duration-150 hover:border-ink/[0.14]',
                  'focus-within:border-accent/55 focus-within:focus-halo focus-within:hover:border-accent/55'
                )}
              >
                <Search size={14} strokeWidth={1.75} className="shrink-0 text-fg-3 transition-colors duration-150 group-focus-within/search:text-accent" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    if (e.target.value) closeThemeMaker()
                  }}
                  placeholder="Search settings…"
                  aria-label="Search settings"
                  className="h-full min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-fg-3 focus-visible:outline-none"
                />
              </label>
              {SECTIONS.map((g) => (
                <div key={g.group} className="mb-4">
                  <p className="small-caps mb-1.5 px-2.5 text-fg-3">{g.group}</p>
                  {g.items.map((it) => {
                    const on = !q && it.id === section
                    return (
                      <button
                        key={it.id}
                        onClick={() => {
                          setQuery('')
                          closeThemeMaker()
                          settingsUi.set((x) => ({ ...x, section: it.id }))
                        }}
                        aria-current={on ? 'page' : undefined}
                        className={cn(
                          'relative flex h-8 w-full items-center gap-2.5 rounded-sm px-2.5 text-body transition-colors duration-150',
                          on ? 'text-fg' : 'text-fg-2 hover:bg-ink/[0.045] hover:text-fg'
                        )}
                      >
                        {on && (
                          <motion.span
                            layoutId="settings-nav"
                            transition={t.base}
                            className="absolute inset-0 rounded-sm bg-ink/[0.07] shadow-[inset_0_1px_0_var(--glass-highlight)]"
                            aria-hidden
                          />
                        )}
                        {/* Windows-style accent pill marking the current section. */}
                        {on && (
                          <motion.span
                            layoutId="settings-nav-pill"
                            transition={t.base}
                            className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-accent"
                            aria-hidden
                          />
                        )}
                        <span className={cn('relative transition-colors duration-150', on ? 'text-accent' : 'text-fg-3')}>{it.icon}</span>
                        <span className="relative">{it.label}</span>
                      </button>
                    )
                  })}
                </div>
              ))}
            </nav>

            {/* Content */}
            <div className="relative flex min-w-0 flex-1 flex-col">
              <header className="flex items-start justify-between gap-4 px-7 pb-5 pt-6">
                <div>
                  <h2 className="text-[18px] font-semibold leading-6 tracking-[-0.01em]">{maker ? 'Theme maker' : q ? 'Search' : current.label}</h2>
                  <p className="mt-1 text-label text-fg-2">
                    {maker
                      ? 'Pick a few colours. Everything else is worked out to match, and the whole app changes as you go.'
                      : q
                        ? `${results.length} ${results.length === 1 ? 'setting' : 'settings'} matching "${query.trim()}"`
                        : current.subtitle}
                  </p>
                </div>
                <button
                  aria-label="Close settings"
                  onClick={closeSettings}
                  title="Close (Esc)"
                  className="-mr-2 -mt-1 flex size-8 items-center justify-center rounded-sm text-fg-2 transition-[background-color,color,transform] duration-150 hover:bg-ink/[0.07] hover:text-fg active:scale-[0.94]"
                >
                  <X size={16} strokeWidth={1.75} />
                </button>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-7">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={maker ? 'maker' : q ? 'search' : section}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={t.fast}
                  >
                    {maker ? (
                      <ThemeMaker />
                    ) : q ? (
                      results.length === 0 ? (
                        <p className="py-10 text-center text-label text-fg-2">No settings match that search.</p>
                      ) : (
                        <div className="flex flex-col gap-4">
                          {ALL.filter((sec) => results.some((r) => r.section === sec.id)).map((sec) => (
                            <div key={sec.id}>
                              <p className="small-caps mb-2 text-fg-3">{sec.label}</p>
                              <Card rows={results.filter((r) => r.section === sec.id)} />
                            </div>
                          ))}
                        </div>
                      )
                    ) : (
                      <Card rows={rows.filter((r) => r.section === section)} />
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

const setPlayback = (patch: Partial<PlaybackSettings>) => updateSettings({ playback: { ...settingsStore.get().playback, ...patch } })

function formatBytes(n: number): string {
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(0)} MB`
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}

function CacheUsage() {
  const [u, setU] = useState<{ bytes: number; songs: number } | null>(null)
  const load = useCallback(() => void api.stream.cacheUsage().then(setU), [])
  useEffect(load, [load])
  return (
    <div className="flex items-center gap-2.5">
      <span className="tabular text-label text-fg-2">{u ? `${formatBytes(u.bytes)} · ${u.songs} ${u.songs === 1 ? 'song' : 'songs'}` : '…'}</span>
      <Button
        size="sm"
        disabled={!u?.songs}
        onClick={async () => {
          await api.stream.clearCache()
          load()
          notify({ tone: 'success', title: 'Playback cache cleared' })
        }}
      >
        Clear
      </Button>
    </div>
  )
}

function PlaybackStatsView() {
  const [x, setX] = useState<Awaited<ReturnType<typeof api.stream.stats>> | null>(null)
  useEffect(() => {
    const load = () => void api.stream.stats().then(setX)
    load()
    const id = setInterval(load, 2000)
    return () => clearInterval(id)
  }, [])
  if (!x) return null
  const ms = (v: number | null) => (v == null ? '–' : `${v} ms`)
  const items: [string, string][] = [
    ['Songs requested', String(x.requests)],
    ['Answered from cache', String(x.cacheHits)],
    ['Answered while buffering', String(x.bufferHits)],
    ['Streamed directly', String(x.direct)],
    ['First audio, median', ms(x.firstByteMedianMs)],
    ['First audio, 95th %', ms(x.firstByteP95Ms)],
    ['Lookups (median)', `${x.lookups} (${ms(x.lookupMedianMs)})`],
    ['Duplicate work avoided', String(x.duplicatesAvoided)],
    ['yt-dlp runs', String(x.processes)],
    ['Failures', String(x.failures)]
  ]
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-md border border-ink/[0.07] bg-ink/[0.025] px-3 py-2.5">
      {items.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3 text-label">
          <span className="text-fg-2">{k}</span>
          <span className="tabular text-fg">{v}</span>
        </div>
      ))}
    </div>
  )
}

function PrepDiagnosticsView() {
  const [x, setX] = useState<PrepDiagnostics | null>(null)
  useEffect(() => {
    const load = () => void api.stream.diagnostics().then(setX)
    load()
    const id = setInterval(load, 2000)
    return () => clearInterval(id)
  }, [])
  if (!x) return null
  const ms = (v: number | null) => (v == null ? '–' : `${v} ms`)
  const r = x.reused
  const items: [string, string][] = [
    ['Workers active / allowed', `${x.workersActive} / ${x.workersAllowed}${x.pausedForMs ? ` (paused ${Math.ceil(x.pausedForMs / 1000)} s)` : ''}`],
    ['Mode', `${x.mode}${x.adaptive ? ', adaptive' : ', fixed'}`],
    ['Queued / running', `${x.queued} / ${x.running}`],
    ['Completed', String(x.completed)],
    ['Average per song', ms(x.avgPrepMs)],
    ['Songs per minute', x.perMinute == null ? '–' : String(x.perMinute)],
    ['Songs per yt-dlp run', String(x.songsPerWorker)],
    ['yt-dlp runs (grouped)', `${x.processes} (${x.groups})`],
    ['yt-dlp startup, median', ms(x.startupMs)],
    ['Duplicate jobs avoided', String(x.duplicatesAvoided)],
    ['Matches reused', String(r.matchesReused)],
    ['Checks reused', String(r.validationsReused)],
    ['Addresses reused', String(r.sourcesReused)],
    ['Expired addresses', String(r.expired)],
    ['Cache hit rate', x.cacheHitRate == null ? '–' : `${Math.round(x.cacheHitRate * 100)}%`],
    ['Playback stalls', String(x.rebuffers)],
    ['Songs remembered', String(r.recordings)],
    ['Matches remembered', String(r.matches)],
    ['Addresses saved', String(r.sources)]
  ]
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-md border border-ink/[0.07] bg-ink/[0.025] px-3 py-2.5">
        {items.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 text-label">
            <span className="text-fg-2">{k}</span>
            <span className="tabular text-fg">{v}</span>
          </div>
        ))}
      </div>
      {(x.adjustments.length > 0 || x.recentErrors.length > 0) && (
        <div className="rounded-md border border-ink/[0.07] bg-ink/[0.025] px-3 py-2.5 text-label text-fg-2">
          {x.adjustments.map((a, i) => (
            <p key={`a${i}`} className="tabular">
              {a.ago}s ago · {a.workers} {a.workers === 1 ? 'worker' : 'workers'} · {a.why}
            </p>
          ))}
          {x.recentErrors.map((e, i) => (
            <p key={`e${i}`} className="tabular text-fg-3">
              {e.ago}s ago · song {e.song} · {e.problem}
            </p>
          ))}
        </div>
      )}
      <div>
        <Button
          size="sm"
          onClick={async () => {
            const d = await api.stream.diagnostics()
            const p = await api.stream.stats()
            await navigator.clipboard.writeText(JSON.stringify({ at: new Date().toISOString(), preparation: d, playback: p }, null, 2))
            notify({ tone: 'success', title: 'Diagnostics copied' })
          }}
        >
          Copy diagnostics
        </Button>
      </div>
    </div>
  )
}

/** Preview tiles: the five built-in themes, your own themes, and New theme. */
function ThemePicker({ value, onChange }: { value: ThemeId; onChange: (t: ThemeId) => void }) {
  const custom = useCustomThemes()
  return (
    <div role="radiogroup" aria-label="Theme" className="grid grid-cols-5 gap-x-2.5 gap-y-3.5">
      {THEME_ORDER.map((id) => (
        <ThemeTile key={id} theme={THEMES[id]} on={id === value} onPick={() => onChange(id)} />
      ))}
      {custom.map((spec) => {
        const id = themeIdFor(spec)
        return <ThemeTile key={id} theme={getTheme(id)} on={id === value} onPick={() => onChange(id)} onEdit={() => openThemeMaker(spec)} />
      })}
      <button onClick={() => openThemeMaker()} className="group/tile flex flex-col gap-1.5 rounded-md text-left outline-offset-4">
        <span className="flex h-[58px] items-center justify-center rounded-sm border border-dashed border-ink/[0.2] text-fg-3 transition-colors duration-150 group-hover/tile:border-accent/60 group-hover/tile:bg-accent/[0.06] group-hover/tile:text-accent">
          <Plus size={18} strokeWidth={1.5} />
        </span>
        <span className="truncate text-label text-fg-2 transition-colors duration-150 group-hover/tile:text-fg">New theme</span>
      </button>
    </div>
  )
}

/** One compact preview: base, sidebar, panel with text lines, and the accent. */
function ThemeTile({ theme: t, on, onPick, onEdit }: { theme: ThemeDef; on: boolean; onPick: () => void; onEdit?: () => void }) {
  const p = t.preview
  return (
    <div className="group/tile relative">
      <button role="radio" aria-checked={on} onClick={onPick} className="flex w-full flex-col gap-1.5 rounded-md text-left outline-offset-4">
        <span
          className={cn(
            'relative block h-[58px] w-full overflow-hidden rounded-sm border transition-[border-color,box-shadow] duration-150 ease-out-soft',
            on ? 'border-accent shadow-[0_0_0_2px_var(--focus-halo)]' : 'border-ink/[0.12] group-hover/tile:border-ink/[0.24]'
          )}
          style={{ background: p.base }}
          aria-hidden
        >
          {/* sidebar */}
          <span className="absolute inset-y-0 left-0 w-[24%]" style={{ background: p.sidebar }}>
            <span className="absolute left-[18%] top-[22%] h-[5px] w-[56%] rounded-full" style={{ background: p.accent, opacity: 0.85 }} />
            <span className="absolute left-[18%] top-[42%] h-[4px] w-[48%] rounded-full" style={{ background: p.muted, opacity: 0.6 }} />
            <span className="absolute left-[18%] top-[58%] h-[4px] w-[52%] rounded-full" style={{ background: p.muted, opacity: 0.6 }} />
          </span>
          {/* content panel */}
          <span
            className="absolute bottom-[16%] left-[32%] right-[9%] top-[18%] rounded-[3px]"
            style={{ background: p.panel, boxShadow: t.mode === 'light' ? '0 1px 2px rgb(0 0 0 / 0.06)' : 'inset 0 0 0 1px rgb(255 255 255 / 0.05)' }}
          >
            <span className="absolute left-[10%] top-[22%] h-[4px] w-[52%] rounded-full" style={{ background: p.text, opacity: 0.8 }} />
            <span className="absolute left-[10%] top-[46%] h-[3px] w-[36%] rounded-full" style={{ background: p.muted }} />
            <span className="absolute bottom-[18%] right-[8%] h-[7px] w-[30%] rounded-[2px]" style={{ background: p.accent }} />
          </span>
          {on && (
            <span className="absolute right-1 top-1 flex size-3.5 items-center justify-center rounded-full bg-accent text-on-accent">
              <Check size={9} strokeWidth={3} />
            </span>
          )}
        </span>
        <span className={cn('truncate text-label transition-colors duration-150', on ? 'font-medium text-fg' : 'text-fg-2 group-hover/tile:text-fg')}>{t.name}</span>
      </button>
      {onEdit && (
        <button
          onClick={onEdit}
          aria-label={`Edit ${t.name}`}
          title="Edit theme"
          className={cn(
            'glass-popover absolute left-1 top-1 flex size-5 items-center justify-center rounded-[5px] text-fg-2 transition-[opacity,color] duration-150 hover:text-fg',
            on ? 'opacity-100' : 'opacity-0 focus-visible:opacity-100 group-hover/tile:opacity-100'
          )}
        >
          <Pencil size={10} strokeWidth={2} />
        </button>
      )}
    </div>
  )
}

/** Plays a sound (or a short sequence) even while its switch is off. */
function PreviewButton({ names, label }: { names: SoundName[]; label: string }) {
  return (
    <button
      aria-label={label}
      title={label}
      data-no-click-sound
      onClick={() => names.forEach((n, i) => setTimeout(() => playSound(n, true), i * 450))}
      className="flex size-8 items-center justify-center rounded-sm text-fg-3 transition-colors duration-150 hover:bg-ink/[0.07] hover:text-fg"
    >
      <Play size={14} strokeWidth={1.75} />
    </button>
  )
}

/** "Last checked 3 hours ago" style line for the update row. */
function updateSummary(st: import('@shared/types/media').ToolUpdateState | null): string {
  if (!st?.lastCheck) return 'Not checked yet.'
  const mins = Math.round((Date.now() - st.lastCheck) / 60_000)
  const when = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`
  const res = st.last?.updated.length ? ` Updated ${st.last.updated.join(', ')}.` : st.last?.error ? ` ${st.last.error}` : ''
  return `Last checked ${when}.${res}`
}

/** 0–100 slider with the value shown; double-click the number to reset to the theme's default. */
function IntensitySlider({ value, fallback, disabled, onChange }: { value: number; fallback: number; disabled: boolean; onChange: (v: number) => void }) {
  return (
    <div className={cn('flex w-[220px] items-center gap-3', disabled && 'pointer-events-none opacity-45')} aria-disabled={disabled}>
      <Scrubber
        value={value}
        max={100}
        step={5}
        ariaLabel="Ambient intensity"
        className="flex-1"
        onChange={(v) => onChange(Math.round(v))}
        onCommit={(v) => onChange(Math.round(v))}
      />
      <button
        onDoubleClick={() => onChange(fallback)}
        title={`Double-click to reset (${fallback})`}
        className="tabular w-8 shrink-0 rounded-sm text-right text-label text-fg-2"
      >
        {value}
      </button>
    </div>
  )
}
