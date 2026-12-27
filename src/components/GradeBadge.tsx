'use client'

/**
 * Grade badge — a tiny phone with the grade letter on its screen.
 *
 * A graphite phone body (bezel + camera notch) wraps a screen that shows the
 * grade letter. The screen gets a soft grade-tinted "wallpaper" so grades are
 * still distinguishable, but the dominant visual is the phone itself:
 * A=emerald, B=sky, C=amber, D=orange, Damaged=rose (✕), else slate.
 */

// Bright screen wallpaper + near-black grade letter for maximum contrast/legibility.
const SCREEN: Record<string, string> = {
  A:       'bg-emerald-200 text-emerald-950',
  B:       'bg-sky-200 text-sky-950',
  C:       'bg-amber-200 text-amber-950',
  D:       'bg-orange-200 text-orange-950',
  DAMAGED: 'bg-rose-200 text-rose-950',
}
const DEFAULT_SCREEN = 'bg-slate-200 text-slate-950'

export default function GradeBadge({ grade, size = 'sm' }: { grade: string; size?: 'sm' | 'xs' }) {
  const cleaned = grade.replace(/^Grade\s*/i, '').trim()
  const key = cleaned.toUpperCase()
  const screen = SCREEN[key] ?? DEFAULT_SCREEN
  const label = key === 'DAMAGED' ? '✕' : cleaned
  const sm = size === 'sm'

  return (
    <span
      title={`Grade ${cleaned}`}
      className={[
        'relative inline-flex items-center justify-center align-middle shrink-0',
        'bg-gradient-to-b from-slate-600 to-slate-900 ring-1 ring-black/25 shadow-sm',
        // Larger phone body so the letter has room to breathe.
        sm ? 'h-[27px] w-[19px] rounded-[5px] p-[2px]' : 'h-[22px] w-[15px] rounded-[4px] p-[1.5px]',
      ].join(' ')}
    >
      {/* camera notch */}
      <span className={['absolute left-1/2 -translate-x-1/2 rounded-full bg-black/50', sm ? 'top-[2.5px] h-[1.5px] w-[5px]' : 'top-[2px] h-[1px] w-[4px]'].join(' ')} />
      {/* screen */}
      <span
        className={[
          'flex h-full w-full items-center justify-center font-black leading-none',
          screen,
          sm ? 'rounded-[3px] text-[14px]' : 'rounded-[2.5px] text-[11px]',
        ].join(' ')}
      >
        {label}
      </span>
    </span>
  )
}
