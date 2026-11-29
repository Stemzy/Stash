import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, ArrowLeft, Check, ClipboardPaste, Copy, Dices, Music2, Play, Trash2 } from 'lucide-react'
import { createStore, useStore } from '@/shared/lib/store'
import { cn } from '@/shared/lib/format'
import { t } from '@/shared/lib/motion'
import { Button } from '@/shared/ui/Button'
import { Switch } from '@/shared/ui/Switch'
import { notify } from '@/shared/ui/toast'
import { settingsStore, updateSettings, useSettings } from '@/entities/settings/model'
import { THEMES, THEME_ORDER, type BuiltinThemeId } from '@/entities/settings/themes'
import { customThemeActions, customThemesStore, newThemeKey } from '@/entities/settings/customThemes'
import {
  MAX_NAME,
  checkSpec,
  cleanName,
  decodeShare,
  encodeShare,
  isHex,
  modeOf,
  randomColors,
  specFrom,
  themeIdFor,
  type CustomThemeSpec,
  type KeyColor
} from '@/entities/settings/themeBuild'

// Theme maker: pick a few colours, see the whole app change as you go, save it
// as your own theme, and share it as a one-line code.

/** The theme being edited (null = the maker is closed). */
export const themeMakerStore = createStore<{ spec: CustomThemeSpec; isNew: boolean } | null>(null)
export const useThemeMaker = () => useStore(themeMakerStore)

export function openThemeMaker(edit?: CustomThemeSpec): void {
  if (edit) {
    themeMakerStore.set({ spec: { ...edit }, isNew: false })
    return
  }
  // A new theme starts from the one in use (if it's built in), otherwise from Default.
  const using: string = settingsStore.get().theme
  const from: BuiltinThemeId = (THEME_ORDER as string[]).includes(using) ? (using as BuiltinThemeId) : 'default'
  themeMakerStore.set({ spec: { id: newThemeKey(), name: nextName(), ...specFrom(from) }, isNew: true })
}
export const closeThemeMaker = () => themeMakerStore.set(null)

function nextName(): string {
  const names = new Set(customThemesStore.get().map((s) => s.name))
  for (let i = 1; ; i++) {
    const n = i === 1 ? 'My theme' : `My theme ${i}`
    if (!names.has(n)) return n
  }
}

const COLORS: { key: KeyColor; label: string; hint: string }[] = [
  { key: 'base', label: 'Background', hint: 'The window. Sets dark or light.' },
  { key: 'sidebar', label: 'Sidebar', hint: 'Left menu and music bar.' },
  { key: 'panel', label: 'Panels', hint: 'Cards, lists and boxes.' },
  { key: 'text', label: 'Text', hint: 'Muted text is made from it.' },
  { key: 'accent', label: 'Accent', hint: 'Highlights, sliders, buttons.' }
]

export function ThemeMaker() {
  const open = useThemeMaker()
  if (!open) return null
  return <Editor key={open.spec.id} initial={open.spec} isNew={open.isNew} />
}

function Editor({ initial, isNew }: { initial: CustomThemeSpec; isNew: boolean }) {
  const [spec, setSpec] = useState(initial)
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const settings = useSettings()
  const warnings = useMemo(() => checkSpec(spec), [spec])
  const flagged = new Set(warnings.map((w) => w.color))
  const mode = modeOf(spec.base)

  // The whole app shows the theme while it's being made; leaving puts the chosen theme back.
  useEffect(() => customThemeActions.preview(spec), [spec])
  useEffect(() => () => customThemeActions.preview(null), [])

  const set = (patch: Partial<CustomThemeSpec>) => setSpec((s) => ({ ...s, ...patch }))

  const save = () => {
    const done = { ...spec, name: cleanName(spec.name) }
    customThemeActions.save(done)
    updateSettings({ theme: themeIdFor(done) })
    closeThemeMaker()
    notify({ tone: 'success', title: isNew ? `"${done.name}" created` : `"${done.name}" saved` })
  }

  const remove = () => {
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    customThemeActions.remove(spec.id)
    if (settings.theme === themeIdFor(spec)) updateSettings({ theme: 'default' })
    closeThemeMaker()
  }

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(encodeShare({ ...spec, name: cleanName(spec.name) }))
      notify({ tone: 'success', title: 'Share code copied', body: 'Paste it into Stash on another PC: Theme maker → Paste a share code.' })
    } catch {
      notify({ tone: 'error', title: "Couldn't copy the share code" })
    }
  }

  const applyCode = (raw: string) => {
    setCode(raw)
    if (!raw.trim()) return setCodeError(false)
    const got = decodeShare(raw)
    setCodeError(!got)
    if (got) {
      setSpec((s) => ({ ...got, id: s.id }))
      setCode('')
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Name */}
      <div className="flex items-center gap-3">
        <button
          onClick={closeThemeMaker}
          aria-label="Back to Appearance"
          title="Back without saving"
          className="flex size-8 shrink-0 items-center justify-center rounded-sm text-fg-2 transition-colors duration-150 hover:bg-ink/[0.07] hover:text-fg"
        >
          <ArrowLeft size={16} strokeWidth={1.75} />
        </button>
        <input
          value={spec.name}
          maxLength={MAX_NAME}
          onChange={(e) => set({ name: e.target.value })}
          aria-label="Theme name"
          placeholder="Theme name"
          className="h-9 min-w-0 flex-1 rounded-sm border border-ink/[0.1] bg-ink/[0.04] px-3 text-section font-semibold outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-fg-3 hover:border-ink/[0.16] focus:border-accent/60 focus:focus-halo"
        />
        <span className="small-caps shrink-0 rounded-full border border-ink/[0.1] px-2 py-0.5 text-fg-2">{mode === 'dark' ? 'Dark' : 'Light'}</span>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_252px] gap-5">
        {/* Controls */}
        <div className="flex min-w-0 flex-col gap-4">
          <Group title="Start from">
            <div className="flex flex-wrap gap-1.5">
              {THEME_ORDER.map((id) => (
                <button
                  key={id}
                  onClick={() => set(specFrom(id))}
                  className="flex h-7 items-center gap-1.5 rounded-full border border-ink/[0.1] pl-1.5 pr-2.5 text-label text-fg-2 transition-colors duration-150 hover:border-ink/[0.2] hover:text-fg"
                >
                  <span className="size-3.5 rounded-full border border-ink/[0.15]" style={{ background: `linear-gradient(135deg, ${THEMES[id].preview.base} 50%, ${THEMES[id].preview.accent} 50%)` }} />
                  {THEMES[id].name}
                </button>
              ))}
              <button
                onClick={() => set(randomColors())}
                className="flex h-7 items-center gap-1.5 rounded-full border border-accent/50 bg-accent/10 px-2.5 text-label font-medium text-fg transition-colors duration-150 hover:bg-accent/18"
              >
                <Dices size={13} strokeWidth={1.75} className="text-accent" />
                Surprise me
              </button>
            </div>
          </Group>

          <Group title="Colours">
            <div className="divide-y divide-ink/[0.055] rounded-md border border-ink/[0.07] bg-[var(--card-bg)]">
              {COLORS.map((c) => (
                <ColorRow key={c.key} label={c.label} hint={c.hint} value={spec[c.key]} warn={flagged.has(c.key)} onChange={(v) => set({ [c.key]: v })} />
              ))}
              <ColorRow
                label="Background glow"
                hint="Soft light from the top."
                value={spec.glow ?? '#ff8fb8'}
                disabled={!spec.glow}
                onChange={(v) => set({ glow: v })}
                before={<Switch ariaLabel="Background glow" checked={!!spec.glow} onChange={(on) => set({ glow: on ? (initial.glow ?? '#ff8fb8') : null })} />}
              />
            </div>
          </Group>

          <AnimatePresence initial={false}>
            {warnings.length > 0 && (
              <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={t.base} className="overflow-hidden">
                <div className="flex flex-col gap-1.5 rounded-md border border-warning/35 bg-warning/[0.07] px-3 py-2.5">
                  {warnings.map((w) => (
                    <p key={w.color} className="flex items-start gap-2 text-label text-fg">
                      <AlertTriangle size={13} strokeWidth={1.75} className="mt-[1px] shrink-0 text-warning" />
                      {w.message}
                    </p>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <Group title="Paste a share code">
            <label
              className={cn(
                'flex h-8 items-center gap-2 rounded-sm border bg-ink/[0.04] px-2.5 transition-[border-color,box-shadow] duration-150',
                codeError ? 'border-danger/60' : 'border-ink/[0.08] hover:border-ink/[0.14] focus-within:border-accent/55 focus-within:focus-halo'
              )}
            >
              <ClipboardPaste size={14} strokeWidth={1.75} className="shrink-0 text-fg-3" />
              <input
                value={code}
                onChange={(e) => applyCode(e.target.value)}
                placeholder="stash-theme:…"
                aria-label="Share code"
                spellCheck={false}
                className="h-full min-w-0 flex-1 bg-transparent font-mono text-label outline-none placeholder:text-fg-3"
              />
            </label>
            {codeError && <p className="mt-1.5 text-label text-danger">That isn't a Stash theme code. It should start with stash-theme:</p>}
          </Group>
        </div>

        {/* Live preview */}
        <div className="sticky top-0 flex flex-col gap-2 self-start">
          <p className="small-caps text-fg-3">Preview</p>
          <MiniApp name={cleanName(spec.name)} />
          <p className="text-meta text-fg-3">The whole app behind this window shows your theme too.</p>
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 border-t border-ink/[0.07] pt-4">
        {!isNew && (
          <Button variant={confirmDelete ? 'danger' : 'ghost'} size="md" icon={<Trash2 size={14} strokeWidth={1.75} />} onClick={remove} onBlur={() => setConfirmDelete(false)}>
            {confirmDelete ? 'Click again to delete' : 'Delete'}
          </Button>
        )}
        <Button variant="ghost" icon={<Copy size={14} strokeWidth={1.75} />} onClick={() => void copyCode()}>
          Copy share code
        </Button>
        <div className="flex-1" />
        <Button onClick={closeThemeMaker}>Cancel</Button>
        <Button variant="solid" icon={<Check size={14} strokeWidth={2} />} onClick={save}>
          {isNew ? 'Create theme' : 'Save'}
        </Button>
      </div>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <p className="small-caps mb-2 text-fg-3">{title}</p>
      {children}
    </div>
  )
}

/** Swatch (opens the colour picker) + hex field. Typing a full #rrggbb applies it. */
function ColorRow({
  label,
  hint,
  value,
  onChange,
  warn,
  disabled,
  before
}: {
  label: string
  hint: string
  value: string
  onChange: (v: string) => void
  warn?: boolean
  disabled?: boolean
  before?: ReactNode
}) {
  const [text, setText] = useState(value)
  const typing = useRef(false)
  useEffect(() => {
    if (!typing.current) setText(value)
  }, [value])

  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-body text-fg">
          {label}
          {warn && <AlertTriangle size={12} strokeWidth={2} className="text-warning" aria-label="Check this colour" />}
        </p>
        <p className="truncate text-label text-fg-3">{hint}</p>
      </div>
      {before}
      <div className={cn('flex items-center gap-1.5 transition-opacity duration-150', disabled && 'pointer-events-none opacity-35')}>
        <label
          className="relative size-7 shrink-0 cursor-default overflow-hidden rounded-[6px] border border-ink/[0.18] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]"
          style={{ background: value }}
          title={`Pick ${label.toLowerCase()} colour`}
        >
          <input
            type="color"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            aria-label={`${label} colour`}
            tabIndex={disabled ? -1 : 0}
            className="absolute inset-0 size-full cursor-default opacity-0"
          />
        </label>
        <input
          value={text}
          onFocus={() => (typing.current = true)}
          onBlur={() => {
            typing.current = false
            setText(value)
          }}
          onChange={(e) => {
            const v = e.target.value.trim()
            setText(v)
            const full = v.startsWith('#') ? v : `#${v}`
            if (isHex(full)) onChange(full.toLowerCase())
          }}
          aria-label={`${label} hex value`}
          spellCheck={false}
          maxLength={7}
          tabIndex={disabled ? -1 : 0}
          className="tabular h-7 w-[78px] rounded-sm border border-ink/[0.08] bg-ink/[0.04] px-2 font-mono text-label uppercase outline-none transition-[border-color,box-shadow] duration-150 hover:border-ink/[0.14] focus:border-accent/55 focus:focus-halo"
        />
      </div>
    </div>
  )
}

/** A tiny copy of the app drawn with the live theme colours. */
function MiniApp({ name }: { name: string }) {
  return (
    <div className="overflow-hidden rounded-md border border-ink/[0.12] bg-base shadow-[var(--shadow-popover)]" aria-hidden>
      <div className="flex h-5 items-center gap-1 border-b border-line px-2">
        <span className="size-1.5 rounded-full bg-accent" />
        <span className="text-[8px] font-semibold text-fg">Stash</span>
      </div>
      <div className="flex h-[176px]">
        <div className="flex w-[62px] shrink-0 flex-col gap-1 border-r border-line bg-sidebar px-1.5 py-2">
          {['Videos', 'Music', 'Library', 'LAB'].map((x, i) => (
            <span key={x} className={cn('flex h-4 items-center gap-1 rounded-[3px] px-1 text-[7px]', i === 2 ? 'bg-accent/12 text-fg' : 'text-fg-2')}>
              <span className={cn('size-1.5 rounded-[2px]', i === 2 ? 'bg-accent' : 'bg-fg-3')} />
              {x}
            </span>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-2.5">
          <p className="truncate text-[10px] font-semibold leading-none text-fg">{name}</p>
          <p className="text-[7px] leading-none text-fg-2">Everything you've downloaded</p>
          <div className="mt-1 flex flex-col gap-1 rounded-[4px] border border-ink/[0.08] bg-surface p-1.5 shadow-[var(--shadow-card)]">
            {['Pink Hour', 'Greenroom', 'Night Drive'].map((x, i) => (
              <div key={x} className={cn('flex items-center gap-1.5 rounded-[3px] px-1 py-0.5', i === 0 && 'bg-selected')}>
                <span className="flex size-3.5 items-center justify-center rounded-[2px] bg-ink/[0.08]">
                  <Music2 size={6} className="text-fg-3" />
                </span>
                <span className={cn('flex-1 truncate text-[7px]', i === 0 ? 'font-medium text-accent' : 'text-fg')}>{x}</span>
                <span className="text-[6px] text-fg-3">3:1{i}</span>
              </div>
            ))}
          </div>
          <div className="mt-auto flex items-center gap-1.5">
            <span className="h-3.5 rounded-[3px] bg-accent px-1.5 text-[7px] font-semibold leading-[14px] text-on-accent">Download</span>
            <span className="h-3.5 rounded-[3px] border border-line-strong px-1.5 text-[7px] leading-[13px] text-fg">Cancel</span>
          </div>
        </div>
      </div>
      <div className="flex h-7 items-center gap-2 border-t border-[var(--glass-border)] bg-[var(--glass-bar-bg)] px-2">
        <span className="size-3.5 rounded-[2px] bg-accent/40" />
        <span className="flex size-4 items-center justify-center rounded-full bg-fg">
          <Play size={6} fill="currentColor" strokeWidth={0} className="translate-x-[0.5px]" style={{ color: 'var(--color-base)' }} />
        </span>
        <span className="relative h-[3px] flex-1 rounded-full bg-ink/[0.12]">
          <span className="absolute inset-y-0 left-0 w-2/5 rounded-full bg-accent" />
        </span>
      </div>
    </div>
  )
}
