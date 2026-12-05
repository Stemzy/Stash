import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'

const version = (JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string }).version

const shared = { '@shared': resolve(__dirname, 'shared') }

/**
 * Stash's Discord Application ID, kept out of the repo: read at build time from
 * the STASH_DISCORD_APP_ID environment variable or from `.env.local` (gitignored),
 * e.g. a line `STASH_DISCORD_APP_ID=123456789012345678`. Missing → empty, and
 * Settings asks for an ID instead.
 */
function discordAppId(): string {
  let id = process.env.STASH_DISCORD_APP_ID ?? ''
  if (!id) {
    try {
      const line = readFileSync(resolve(__dirname, '.env.local'), 'utf8').split(/\r?\n/).find((l) => /^\s*STASH_DISCORD_APP_ID\s*=/.test(l))
      id = line ? line.split('=')[1].trim().replace(/^["']|["']$/g, '') : ''
    } catch { /* no .env.local */ }
  }
  return /^\d{17,20}$/.test(id) ? id : ''
}

export default defineConfig({
  main: {
    resolve: { alias: shared },
    build: { rollupOptions: { input: { main: resolve(__dirname, 'electron/main.ts'), labWorker: resolve(__dirname, 'electron/services/lab/worker.ts') } } }
  },
  preload: {
    resolve: { alias: shared },
    build: { rollupOptions: { input: { index: resolve(__dirname, 'preload/index.ts') } } }
  },
  renderer: {
    root: resolve(__dirname, 'src'),
    resolve: { alias: { ...shared, '@': resolve(__dirname, 'src') } },
    plugins: [react(), tailwindcss()],
    define: { __APP_VERSION__: JSON.stringify(version), __DISCORD_APP_ID__: JSON.stringify(discordAppId()) },
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/index.html') } } }
  }
})
