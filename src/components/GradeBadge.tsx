'use client'

/**
 * Grade badge — a tiny phone with the grade letter on its screen.
 *
 * A graphite phone body (bezel + camera notch) wraps a screen that shows the
 * grade letter. The screen gets a soft grade-tinted "wallpaper" so grades are
 * still distinguishable, but the dominant visual is the phone itself:
 * A=emerald, B=sky, C=amber, D=orange, Damaged=rose (✕), else slate.
 */

const SCREEN: Record<string, string> = {
  A:       'bg-emerald-100 text-emerald-700',
  B:       'bg-sky-100 text-sky-700',
  C:       'bg-amber-100 text-amber-700',
  D:       'bg-orange-100 text-orange-700',
  DAMAGED: 'bg-rose-100 text-rose-700',
}
const DEFAULT_SCREEN = 'bg-slate-100 text-slate-700'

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
        sm ? 'h-[22px] w-[15px] rounded-[4px] p-[1.5px]' : 'h-[18px] w-[12px] rounded-[3px] p-[1px]',
      ].join(' ')}
    >
      {/* camera notch */}
      <span className={['absolute left-1/2 -translate-x-1/2 rounded-full bg-black/50', sm ? 'top-[2px] h-[1.5px] w-[4px]' : 'top-[1.5px] h-[1px] w-[3px]'].join(' ')} />
      {/* screen */}
      <span
        className={[
          'flex h-full w-full items-center justify-center font-black leading-none tracking-tight',
          screen,
          sm ? 'rounded-[2.5px] text-[10px]' : 'rounded-[2px] text-[8px]',
        ].join(' ')}
      >
        {label}
      </span>
    </span>
  )
}
