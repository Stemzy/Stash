import { startDiscordPresence } from '@/features/discord/presence'
import { installClickSounds } from '@/features/sounds/sounds'
import { useEffect, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { useActivePage, type PageId } from '@/shared/model/navigation'
import { cn } from '@/shared/lib/format'
import { t } from '@/shared/lib/motion'
import { useSettings, intensityFor, useCurrentTheme } from '@/entities/settings/model'
import { seedSamples } from '@/entities/job/model'
import { TitleBar, Sidebar } from '@/widgets/Chrome'
import { AmbientBackdrop, useBackdropFor } from '@/widgets/AmbientBackdrop'
import { BackgroundArt } from '@/widgets/BackgroundArt'
import { useLive } from '@/features/player/live'
import { QueueStrip } from '@/widgets/QueueStrip'
import { Toaster } from '@/widgets/Toaster'
import { UpdateBanner } from '@/widgets/UpdateBanner'
import { VideosPage } from '@/pages/VideosPage'
import { MusicPage } from '@/pages/MusicPage'
import { QueuePage } from '@/pages/QueuePage'
import { HistoryPage } from '@/pages/HistoryPage'
import { LibraryPage } from '@/pages/LibraryPage'
import { LabPage } from '@/pages/LabPage'
import { MusicBar } from '@/widgets/MusicBar'
import { NowPlaying, useNowPlaying } from '@/features/player/NowPlaying'
import { usePlayer } from '@/features/player/model'
import { SettingsModal } from '@/widgets/SettingsModal'
import { useArtworkAccent } from '@/features/artwork-accent/useArtworkAccent'
import { CreatePlaylistDialog } from '@/features/playlists/CreatePlaylistDialog'
import { resumeImports } from '@/features/playlists/importer'
import { startReadiness } from '@/features/playlists/readiness'
import { FixMatchDialog } from '@/features/playlists/FixMatchDialog'

const PAGES: Record<PageId, () => ReactNode> = {
  videos: VideosPage,
  music: MusicPage,
  library: LibraryPage,
  lab: LabPage,
  queue: QueuePage,
  history: HistoryPage
}

export function App() {
  const active = useActivePage()
  const settings = useSettings()
  const { backdrop, liveBackdrop, backgroundArt } = settings
  const look = useCurrentTheme()
  const intensity = intensityFor(settings, look.id)
  const live = useLive()
  const pageArtwork = useBackdropFor(active)
  const np = useNowPlaying()
  const music = usePlayer()
  const stage = np.open && !!music.current
  const artwork = stage ? music.current?.thumbnailUrl : pageArtwork

  useEffect(seedSamples, [])
  useEffect(installClickSounds, [])
  useArtworkAccent()
  useEffect(() => {
    startReadiness()
    startDiscordPresence()
    resumeImports()
  }, [])

  return (
    <div className="relative flex h-full flex-col bg-base text-fg">
      <AmbientBackdrop
        src={artwork}
        style={backdrop}
        theme={look}
        intensity={intensity}
        orbit={liveBackdrop}
        // Reacts to the beat in the Library and on Now Playing, while something plays.
        live={(stage || active === 'library') && live.mode !== 'none' ? { mode: live.mode, video: live.video } : undefined}
        stage={stage}
      />
      {/* Above the artwork tint, below every piece of UI. */}
      {backgroundArt && (
        <motion.div className="pointer-events-none absolute inset-0" initial={false} animate={{ opacity: stage ? 0 : 1 }} transition={t.base}>
          <BackgroundArt theme={look} />
        </motion.div>
      )}
      <TitleBar hidden={stage} />
      <div className={cn('relative flex min-h-0 flex-1 border-t transition-colors duration-300', stage ? 'border-transparent' : 'border-line')}>
        <NowPlaying />
        <motion.div
          className="flex min-w-0 flex-1"
          initial={false}
          animate={{ opacity: stage ? 0 : 1 }}
          transition={t.base}
          style={{ pointerEvents: stage ? 'none' : undefined }}
          aria-hidden={stage || undefined}
        >
        <Sidebar />
        <main className="relative flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            {/* Pages stay mounted so a half-finished link survives switching pages. */}
            {(Object.keys(PAGES) as PageId[]).map((id) => {
              const PageView = PAGES[id]
              const on = id === active
              return (
                <motion.div
                  key={id}
                  aria-hidden={!on}
                  initial={false}
                  animate={{ opacity: on ? 1 : 0, y: on ? 0 : 4 }}
                  transition={t.base}
                  className={cn('absolute inset-0 overflow-y-auto', !on && 'pointer-events-none invisible')}
                >
                  <PageView />
                </motion.div>
              )
            })}
          </div>
          {(active === 'videos' || active === 'music') && <QueueStrip />}
          <MusicBar />
        </main>
        </motion.div>
      </div>
      <SettingsModal />
      <CreatePlaylistDialog />
      <FixMatchDialog />
      <Toaster />
      <UpdateBanner />
    </div>
  )
}
