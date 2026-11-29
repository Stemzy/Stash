/** A thin spinning ring around a round button while a song is loading. */
export function LoadingRing({ show, size }: { show: boolean; size: number }) {
  if (!show) return null
  return (
    <svg aria-hidden className="pointer-events-none absolute -inset-[3px] animate-spin [animation-duration:0.9s]" width={size + 6} height={size + 6} viewBox="0 0 40 40">
      <circle cx="20" cy="20" r="18.5" fill="none" stroke="var(--color-accent)" strokeOpacity="0.22" strokeWidth="2" />
      <path d="M20 1.5 A18.5 18.5 0 0 1 38.5 20" fill="none" stroke="var(--color-accent)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}
