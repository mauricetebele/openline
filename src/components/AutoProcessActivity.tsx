'use client'
/**
 * Live "what is the Auto Process robot doing right now" readout, fed by
 * useAutoProcessStatus() / GET /api/auto-process/status (`activity`).
 *
 *  - variant 'compact' — directly under the Auto Process button on the desktop
 *                        fulfillment grid toolbar
 *  - variant 'mobile'  — under the Auto Process control on /m/fulfillment
 *  - variant 'card'    — top of /m/auto-shipping-batches and the settings modal
 */
import { useEffect, useState } from 'react'
import { clsx } from 'clsx'
import { AlertTriangle, CheckCircle2, Clock, Loader2, Power, XCircle } from 'lucide-react'
import { fmtNyClock, type AutoProcessActivity } from '@/lib/auto-process/activity'

function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

/** Re-render every second while something is ticking. */
function useNow(tick: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!tick) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [tick])
  return now
}

const TONE: Record<AutoProcessActivity['state'], { box: string; text: string; bar: string }> = {
  working:       { box: 'border-indigo-200 bg-indigo-50',  text: 'text-indigo-800',  bar: 'bg-indigo-500' },
  buying_labels: { box: 'border-indigo-200 bg-indigo-50',  text: 'text-indigo-800',  bar: 'bg-emerald-500' },
  waiting:       { box: 'border-amber-200 bg-amber-50',    text: 'text-amber-900',   bar: 'bg-amber-500' },
  last_failed:   { box: 'border-red-200 bg-red-50',        text: 'text-red-800',     bar: 'bg-red-500' },
  last_aborted:  { box: 'border-gray-200 bg-gray-50',      text: 'text-gray-800',    bar: 'bg-gray-500' },
  stalled:       { box: 'border-orange-200 bg-orange-50',  text: 'text-orange-800',  bar: 'bg-orange-500' },
  off:           { box: 'border-gray-200 bg-gray-50',      text: 'text-gray-600',    bar: 'bg-gray-400' },
}

function StateIcon({ a, size }: { a: AutoProcessActivity; size: number }) {
  if (a.active) return <Loader2 size={size} className="animate-spin shrink-0" />
  if (a.state === 'off') return <Power size={size} className="shrink-0" />
  if (a.state === 'last_failed') return <XCircle size={size} className="shrink-0" />
  if (a.state === 'stalled' || a.state === 'last_aborted') return <AlertTriangle size={size} className="shrink-0" />
  if (a.lastRun?.status === 'COMPLETED') return <CheckCircle2 size={size} className="shrink-0" />
  return <Clock size={size} className="shrink-0" />
}

export function AutoProcessActivityStatus({ activity: a, variant = 'compact', className }: {
  activity: AutoProcessActivity | null
  variant?: 'compact' | 'mobile' | 'card'
  className?: string
}) {
  const ticking = !!a && (a.active || !!a.nextCycleAt)
  const now = useNow(ticking)
  if (!a) return null

  const tone = TONE[a.state] ?? TONE.off
  const sinceMs = a.since ? now - Date.parse(a.since) : null
  const untilMs = a.untilAt ? Date.parse(a.untilAt) - now : null
  const nextMs = a.nextCycleAt ? Date.parse(a.nextCycleAt) - now : null
  const pct = a.progress && a.progress.total > 0 ? Math.min(100, (a.progress.done / a.progress.total) * 100) : null
  const failPct = a.progress?.failed && a.progress.total > 0 ? (a.progress.failed / a.progress.total) * 100 : 0
  const okPct = pct != null ? Math.max(0, pct - failPct) : 0

  const sinceText = a.since
    ? a.active
      ? `since ${fmtNyClock(a.since, true)}${sinceMs != null && sinceMs >= 0 ? ` · ${fmtDuration(sinceMs)}` : ''}`
      : `${a.state === 'off' ? 'since' : 'at'} ${fmtNyClock(a.since)}`
    : null

  const lastRunText = a.state === 'waiting' && a.lastRun?.status === 'COMPLETED' && a.lastRun.finishedAt
    ? `Last cycle finished ${fmtNyClock(a.lastRun.finishedAt)}` +
      (a.lastRun.ordersBatched != null ? ` — ${a.lastRun.ordersBatched} batched` : '') +
      (a.lastRun.skipped != null ? `, ${a.lastRun.skipped} skipped` : '')
    : null

  const nextText = a.nextCycleAt
    ? a.nextCycleTurnsOff
      ? `Turns off at midnight ET (${fmtNyClock(a.nextCycleAt)}) — no more cycles today`
      : `Next cycle ${fmtNyClock(a.nextCycleAt)}${nextMs != null && nextMs > 0 ? ` (in ${fmtDuration(nextMs)})` : ''}`
    : null

  const progressText = a.progress && a.progress.total > 0
    ? a.phase === 'buying_labels'
      ? `${a.progress.done}/${a.progress.total} labels${a.progress.failed ? ` · ${a.progress.failed} failed` : ''}`
      : `${a.progress.done}/${a.progress.total}`
    : null

  const big = variant !== 'compact'
  const tooltip = [a.label, a.detail, sinceText, progressText, nextText].filter(Boolean).join(' — ')

  return (
    <div
      role="status"
      aria-live="polite"
      title={variant === 'compact' ? tooltip : undefined}
      className={clsx(
        'rounded-lg border', tone.box, tone.text,
        variant === 'compact' && 'w-full max-w-[300px] px-2 py-1 text-[10px] leading-tight',
        variant === 'mobile' && 'w-full px-3 py-2 text-[12px] leading-snug',
        variant === 'card' && 'w-full px-3 py-2.5 text-[12px] leading-snug shadow-sm',
        className,
      )}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <StateIcon a={a} size={big ? 14 : 11} />
        <span className={clsx('font-semibold', variant === 'compact' ? 'truncate' : '', variant === 'card' && 'text-[13px]')}>
          {variant === 'card' ? 'Auto Process: ' : ''}{a.label}
        </span>
        {sinceText && big && <span className="ml-auto shrink-0 tabular-nums opacity-75">{sinceText}</span>}
      </div>
      {sinceText && !big && <p className="mt-0.5 tabular-nums opacity-75 truncate">{sinceText}</p>}

      {a.detail && a.state !== 'off' && (
        <p className={clsx('mt-0.5 opacity-90 break-words', variant === 'compact' && 'truncate')}>
          {a.detail}
          {untilMs != null && untilMs > 0 && <span className="tabular-nums"> · {Math.ceil(untilMs / 1000)}s left</span>}
        </p>
      )}

      {pct != null && (
        <div className="mt-1 flex items-center gap-1.5">
          <div className={clsx('relative flex-1 rounded-full bg-white/80 overflow-hidden', big ? 'h-2' : 'h-1.5')}>
            <div className={clsx('absolute inset-y-0 left-0 transition-all duration-500', tone.bar)} style={{ width: `${okPct}%` }} />
            {failPct > 0 && <div className="absolute inset-y-0 bg-red-500" style={{ left: `${okPct}%`, width: `${failPct}%` }} />}
          </div>
          {progressText && <span className="shrink-0 tabular-nums font-medium">{progressText}</span>}
        </div>
      )}

      {lastRunText && <p className={clsx('mt-0.5 opacity-75', variant === 'compact' && 'truncate')}>{lastRunText}</p>}
      {nextText && <p className={clsx('mt-0.5 font-medium tabular-nums', variant === 'compact' && 'truncate')}>{nextText}</p>}
      {a.state === 'off' && a.detail && <p className="mt-0.5 opacity-75">{a.detail}</p>}
    </div>
  )
}
