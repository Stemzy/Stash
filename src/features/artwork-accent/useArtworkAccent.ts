import { useEffect } from 'react'
import { usePlayer } from '@/features/player/model'
import { useCurrentTheme, useSettings } from '@/entities/settings/model'
import { useThemePreview } from '@/entities/settings/customThemes'
import { setAccentOverride } from '@/entities/settings/applyTheme'
import { extractPalette } from '@/shared/lib/palette'
import { accentFromPalette } from '@/shared/lib/accent'

/**
 * Album-art theme: while a song is loaded in the player, the app's accent
 * (active items, sliders, buttons, focus rings) takes a colour from its cover,
 * toned so it stays readable in the current theme. Grey covers, no cover, no
 * song, or the setting turned off → the theme's own accent.
 */
export function useArtworkAccent(): void {
  const { artworkAccent } = useSettings()
  const t = useCurrentTheme()
  // While a theme is being made, show its own accent, not the song's.
  const editing = !!useThemePreview()
  const cover = usePlayer().current?.thumbnailUrl

  useEffect(() => {
    if (!artworkAccent || !cover || editing) {
      setAccentOverride(null)
      return
    }
    let live = true
    void extractPalette(cover).then((p) => {
      if (!live) return
      setAccentOverride(accentFromPalette(p.hsl, { mode: t.mode, base: t.vars['--color-base']!, onAccent: t.vars['--color-on-accent']! }))
    })
    return () => {
      live = false
    }
  }, [artworkAccent, cover, t, editing])
}
