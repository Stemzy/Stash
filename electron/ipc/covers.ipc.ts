import { ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { IPC } from '../../shared/ipc-contract'
import { deleteThumb, saveThumb } from '../services/jobs/thumbs'

// Playlist covers you choose: saved as small picture files next to History's
// thumbnails and shown through the same private app-thumb:// link. Each picture
// gets a new id, so a changed cover never shows the old one from the cache.

const COVER = /^app-thumb:\/\/t\/([0-9a-f-]{36})$/

export function registerCoversIpc(): void {
  // The app sends a square JPEG it has already shrunk (a data: URL); saveThumb checks it's a real image type.
  ipcMain.handle(IPC.coverSave, async (_e, dataUrl: unknown) => (await saveThumb(randomUUID(), dataUrl).catch(() => undefined)) ?? null)
  ipcMain.handle(IPC.coverRemove, async (_e, url: unknown) => {
    const m = typeof url === 'string' ? url.match(COVER) : null
    if (m) await deleteThumb(m[1]!)
  })
}
