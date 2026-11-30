// A picture you choose for a playlist cover: cropped to a centred square and
// shrunk to 640 px here, before it's saved (a phone photo becomes ~100 KB).

const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']
const MAX_BYTES = 25 * 1024 * 1024
export const COVER_ACCEPT = TYPES.join(',')

export async function squareCover(file: File, size = 640): Promise<string> {
  if (!TYPES.includes(file.type)) throw new Error('Choose a PNG, JPEG, WebP, GIF, AVIF or BMP image.')
  if (file.size > MAX_BYTES) throw new Error('That image is over 25 MB.')
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(file)
  } catch {
    throw new Error('That file couldn’t be opened as an image.')
  }
  const side = Math.min(bmp.width, bmp.height)
  const out = Math.max(64, Math.min(size, side))
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = out
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, out, out)
  bmp.close()
  return canvas.toDataURL('image/jpeg', 0.9)
}
