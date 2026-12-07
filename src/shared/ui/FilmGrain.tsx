// Film grain: a fine, slowly shifting noise texture over a view, for a warm,
// analogue feel. One small tile is drawn once and reused; the movement is a
// GPU transform (no repainting), and it holds still for reduced motion.

let tile: string | null = null

/** A 220 px tile of soft grey grain (drawn once per app run). */
function grainTile(): string {
  if (tile) return tile
  const size = 220
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')
  if (!ctx) return (tile = '')
  const img = ctx.createImageData(size, size)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    // Two random draws averaged: grain clustered round mid-grey, so it never looks like static.
    const v = ((Math.random() + Math.random()) / 2) * 255
    d[i] = d[i + 1] = d[i + 2] = v
    d[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  return (tile = c.toDataURL('image/png'))
}

/** Grain over the parent (which must be positioned). Doesn't catch clicks. */
export function FilmGrain({ strength = 0.075 }: { strength?: number }) {
  const url = grainTile()
  if (!url) return null
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-[60] overflow-hidden" style={{ opacity: strength, mixBlendMode: 'overlay' }}>
      <div className="film-grain absolute -inset-[110px]" style={{ backgroundImage: `url(${url})`, backgroundSize: '220px 220px' }} />
    </div>
  )
}
