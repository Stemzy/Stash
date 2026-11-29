import { run } from '../runner/runner'
import { requireTools } from '../binaries/tools'
import { baseArgs } from '../extractor/extractor'
import type { ToolPaths } from '../binaries/binaries'

// yt-dlp for streaming: always an argument array (no shell), always `--` before
// the address, and never more than a few running at once.

const MAX_PARALLEL = 3
let running = 0
const waiting: (() => void)[] = []

/** `urgent` work (the preparation engine, which keeps its own limits) never waits behind background searches. */
async function slot<T>(fn: () => Promise<T>, urgent = false): Promise<T> {
  if (!urgent && running >= MAX_PARALLEL) await new Promise<void>((r) => waiting.push(r))
  running++
  try {
    return await fn()
  } finally {
    running--
    waiting.shift()?.()
  }
}

export class ToolMissingError extends Error {}

export async function streamTools(): Promise<ToolPaths> {
  const tools = await requireTools(['ytdlp'])
  if (!tools?.ytdlp) throw new ToolMissingError('yt-dlp is missing')
  return tools
}

/** Runs yt-dlp and parses its single JSON answer. `target` is a checked URL or search ("ytsearch5:…"). */
export async function ytdlpJson(extra: string[], target: string, timeoutMs: number, signal?: AbortSignal, urgent = false): Promise<Record<string, unknown>> {
  const tools = await streamTools()
  return slot(async () => {
    const args = [...baseArgs(tools), '--dump-single-json', '--skip-download', '--no-progress', ...extra, '--', target]
    const r = await run(tools.ytdlp!, args, { timeoutMs, signal, maxStdout: 48 * 1024 * 1024 })
    if (r.code !== 0 || !r.stdout.trim()) {
      const why = r.timedOut ? 'timed out' : (r.stderrTail.filter((l) => /ERROR/.test(l)).pop() ?? r.stderrTail.join(' ').slice(-300) ?? `exit ${r.code}`)
      throw new Error(why.replace(/^ERROR:\s*/, '').slice(0, 300))
    }
    return JSON.parse(r.stdout) as Record<string, unknown>
  }, urgent)
}

export const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
export const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
