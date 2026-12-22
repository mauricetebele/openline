'use client'

/**
 * Grade badge — a sleek, color-coded gem/shield chip.
 *
 * Replaces the old purple magnifying-glass lens. Each grade gets its own color
 * so grades are distinguishable at a glance (A=emerald, B=sky, C=amber,
 * D=orange, Damaged=rose, anything else=slate), rendered as a glossy gradient
 * chip with a bold white letter, an inset ring, and a subtle top shine.
 */

type GradeStyle = { grad: string; ring: string; glow: string }

const GRADE_STYLES: Record<string, GradeStyle> = {
  A:       { grad: 'from-emerald-400 to-emerald-600', ring: 'ring-emerald-700/30', glow: 'shadow-emerald-500/30' },
  B:       { grad: 'from-sky-400 to-sky-600',         ring: 'ring-sky-700/30',     glow: 'shadow-sky-500/30' },
  C:       { grad: 'from-amber-300 to-amber-500',     ring: 'ring-amber-700/30',   glow: 'shadow-amber-500/30' },
  D:       { grad: 'from-orange-400 to-orange-600',   ring: 'ring-orange-700/30',  glow: 'shadow-orange-500/30' },
  DAMAGED: { grad: 'from-rose-400 to-rose-600',       ring: 'ring-rose-700/30',    glow: 'shadow-rose-500/30' },
}
const DEFAULT_STYLE: GradeStyle = { grad: 'from-slate-400 to-slate-600', ring: 'ring-slate-700/30', glow: 'shadow-slate-500/30' }

export default function GradeBadge({ grade, size = 'sm' }: { grade: string; size?: 'sm' | 'xs' }) {
  const cleaned = grade.replace(/^Grade\s*/i, '').trim()
  const key = cleaned.toUpperCase()
  const style = GRADE_STYLES[key] ?? DEFAULT_STYLE
  // Keep single letters as-is; shorten the long "Damaged" label to a tight tag.
  const label = key === 'DAMAGED' ? 'DMG' : cleaned
  const sm = size === 'sm'

  return (
    <span
      title={`Grade ${cleaned}`}
      className={[
        'relative inline-flex items-center justify-center overflow-hidden select-none align-middle',
        'rounded-[5px] font-black uppercase tracking-tight text-white leading-none',
        'bg-gradient-to-br ring-1 ring-inset shadow-sm',
        style.grad, style.ring, style.glow,
        sm ? 'h-5 min-w-[20px] px-1 text-[11px]' : 'h-4 min-w-[16px] px-[3px] text-[9px]',
      ].join(' ')}
    >
      {/* glossy top shine */}
      <span className="pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-white/25 rounded-t-[5px]" />
      <span className="relative drop-shadow-[0_1px_0_rgba(0,0,0,0.25)]">{label}</span>
    </span>
  )
}
