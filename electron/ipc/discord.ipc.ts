import { BrowserWindow, ipcMain } from 'electron'
import { IPC } from '../../shared/ipc-contract'
import { configureDiscord, discordStatus, onDiscordStatus, setDiscordPresence } from '../services/discord/presence'

export function registerDiscordIpc(): void {
  ipcMain.handle(IPC.discordConfigure, (_e, c: unknown) => configureDiscord(c))
  ipcMain.handle(IPC.discordPresence, (_e, p: unknown) => setDiscordPresence(p))
  ipcMain.handle(IPC.discordStatus, () => discordStatus())
  onDiscordStatus((s) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(IPC.discordStatusEvent, s)
  })
}
