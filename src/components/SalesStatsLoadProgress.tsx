'use client'

import { useEffect, useState } from 'react'
import {
  formatSalesStatsEta,
  salesStatsEtaMs,
  salesStatsProgressPercent,
  type SalesStatsLoadProgress,
} from '@/components/useSalesStatsReport'

export default function SalesStatsLoadProgress({
  progress,
  startedAt,
  compact,
}: {
  progress: SalesStatsLoadProgress | null
  startedAt: number | null
  compact?: boolean
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [])

  const percent = salesStatsProgressPercent(progress)
  const elapsed = startedAt ? Math.max(0, now - startedAt) : 0
  const eta = salesStatsEtaMs(progress, elapsed)
  const determinate = percent != null

  return (
    <div className={compact ? 'w-full' : 'w-full max-w-md mx-auto'} role="status" aria-live="polite">
      <div className="flex items-center justify-between gap-3 text-[12px] text-gray-600 mb-1.5">
        <span className="min-w-0 truncate">{progress?.label ?? 'Loading sales statistics…'}</span>
        <span className="shrink-0 tabular-nums font-semibold text-gray-800">
          {determinate ? `${percent}%` : 'Working…'}
        </span>
      </div>
      <div className="h-2.5 rounded-full bg-gray-200 overflow-hidden">
        {determinate ? (
          <div
            className="h-full rounded-full bg-amazon-blue transition-[width] duration-300"
            style={{ width: `${percent}%` }}
          />
        ) : (
          <div className="h-full w-1/3 rounded-full bg-amazon-blue/70 animate-pulse" />
        )}
      </div>
      <p className="mt-1.5 text-[12px] text-gray-500">
        {eta != null && eta > 0
          ? formatSalesStatsEta(eta)
          : progress?.phase === 'finishing' || percent === 100
            ? 'Finishing…'
            : determinate
              ? 'Estimating time remaining…'
              : 'Counting work before estimating time remaining'}
      </p>
    </div>
  )
}
