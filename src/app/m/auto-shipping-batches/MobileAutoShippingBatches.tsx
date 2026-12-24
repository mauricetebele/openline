'use client'
/**
 * Phone "Auto Shipping Batches" monitor. Lists ONLY Auto Process activity,
 * newest first (one entry per cycle, from /api/auto-process/feed):
 *   - label batches an Auto Process cycle started — live progress, the
 *     lightning "Auto Processed" mark and the AutoProcessBatchSummary
 *     (cycle counts, per-order decisions + trail, label bought/failed)
 *   - cycles that started no label batch (AutoProcessRunCard)
 * Manual label batches are never shown. Polls fast while anything is active,
 * slower otherwise, and pauses while the tab is hidden.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { clsx } from 'clsx'
import {
  AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Clock, FlaskConical, Loader2, Printer,
  RefreshCw, RefreshCcw, Tag, XCircle, Zap,
} from 'lucide-react'
import { AutoProcessBatchSummary, AutoProcessRunCard, AutoProcessedBadge } from '@/components/AutoProcessBatchSummary'
import type { AutoProcessFeedBatch, AutoProcessFeedEntry, LabelBatchStatusValue } from '@/lib/auto-process/run-types'
import { HeaderButton, MobileHeader, Segmented } from '@/components/mobile/MobileKit'
import { useRegisterMobileRefresh } from '@/components/mobile/MobileRefresh'
import { AutoProcessActivityStatus } from '@/components/AutoProcessActivity'
import type { AutoProcessActivity } from '@/lib/auto-process/activity'

const PAGE = 40
const MAX = 100
const FAST_MS = 4000
const SLOW_MS = 15000

type Filter = 'all' | 'batches' | 'runs'

const BATCH_PILL: Record<LabelBatchStatusValue, { label: string; cls: string }> = {
  PENDING:   { label: 'Queued',     cls: 'bg-gray-100 text-gray-600' },
  RUNNING:   { label: 'Processing', cls: 'bg-indigo-100 text-indigo-700' },
  COMPLETED: { label: 'Completed',  cls: 'bg-emerald-100 text-emerald-700' },
  FAILED:    { label: 'Failed',     cls: 'bg-red-100 text-red-700' },
}

const ITEM_LABEL: Record<LabelBatchStatusValue, { label: string; cls: string }> = {
  PENDING:   { label: 'Queued',     cls: 'text-gray-500' },
  RUNNING:   { label: 'Processing', cls: 'text-blue-700' },
  COMPLETED: { label: 'Label bought', cls: 'text-emerald-700' },
  FAILED:    { label: 'Failed',     cls: 'text-red-700' },
}

function fmtTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return isNaN(d.getTime()) ? '—' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

const isBatchActive = (b: AutoProcessFeedBatch) => b.status === 'PENDING' || b.status === 'RUNNING'
const isEntryActive = (e: AutoProcessFeedEntry) =>
  e.run.status === 'RUNNING' || (e.kind === 'batch' && isBatchActive(e.batch))

/** Segmented per-order strip (falls back to a fill bar for big batches). */
function ProgressBar({ b }: { b: AutoProcessFeedBatch }) {
  const total = b.totalOrders
  if (total > 0 && total <= 120 && b.items.length === total) {
    return (
      <div className="flex items-stretch gap-[2px] h-3">
        {b.items.map(it => (
          <div key={it.id} className={clsx('flex-1 rounded-[2px] transition-colors duration-300',
            it.status === 'COMPLETED' ? 'bg-emerald-500'
            : it.status === 'FAILED' ? 'bg-red-500'
            : it.status === 'RUNNING' ? 'bg-indigo-500 animate-pulse'
            : 'bg-gray-200')} />
        ))}
      </div>
    )
  }
  const okPct = total > 0 ? (b.completed / total) * 100 : 0
  const failPct = total > 0 ? (b.failed / total) * 100 : 0
  return (
    <div className="relative h-3 rounded-full bg-gray-200 overflow-hidden">
      <div className={clsx('absolute inset-y-0 left-0 bg-emerald-500', isBatchActive(b) && 'animate-pulse')} style={{ width: `${okPct}%` }} />
      {b.failed > 0 && <div className="absolute inset-y-0 bg-red-500" style={{ left: `${okPct}%`, width: `${failPct}%` }} />}
    </div>
  )
}

function AutoBatchCard({ entry }: { entry: Extract<AutoProcessFeedEntry, { kind: 'batch' }> }) {
  const { batch: b, run } = entry
  const [showItems, setShowItems] = useState(false)
  const active = isBatchActive(b)
  const done = b.completed + b.failed
  const pill = BATCH_PILL[b.status] ?? BATCH_PILL.PENDING
  return (
    <div className={clsx('rounded-2xl border bg-white shadow-sm overflow-hidden', active ? 'border-indigo-300' : 'border-amber-200')}>
      <div className="px-3 pt-3 pb-2 space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {b.status === 'RUNNING' ? <RefreshCcw size={15} className="animate-spin text-indigo-500 shrink-0" />
            : b.status === 'COMPLETED' ? <CheckCircle2 size={15} className="text-emerald-500 shrink-0" />
            : b.status === 'FAILED' ? <XCircle size={15} className="text-red-500 shrink-0" />
            : <Clock size={15} className="text-gray-400 shrink-0" />}
          <span className={clsx('text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full', pill.cls)}>{pill.label}</span>
          <AutoProcessedBadge />
          {b.isTest && <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-600"><FlaskConical size={10} /> Test</span>}
          <span className="ml-auto text-[12px] text-gray-500">{fmtTime(b.createdAt)}</span>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="text-[15px] font-bold text-gray-900">Label batch</span>
          <span className="text-[13px] font-semibold tabular-nums text-gray-700">
            {done}/{b.totalOrders} done
            {b.completed > 0 && <span className="text-emerald-700"> · {b.completed} bought</span>}
            {b.failed > 0 && <span className="text-red-600"> · {b.failed} failed</span>}
          </span>
        </div>
        <ProgressBar b={b} />
        {!active && b.completedAt && (
          <p className="text-[11px] text-gray-500">Finished {fmtTime(b.completedAt)}</p>
        )}
        <div className="flex items-center gap-3 flex-wrap">
          <button type="button" onClick={() => setShowItems(s => !s)}
            className="inline-flex items-center gap-1 min-h-[36px] text-[12px] font-medium text-gray-700">
            {showItems ? <ChevronUp size={14} /> : <ChevronDown size={14} />} Orders ({b.items.length})
          </button>
          {b.status === 'COMPLETED' && b.completed > 0 && (
            <a href={`/api/orders/label-batch/${b.id}/labels`} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-1 min-h-[36px] text-[12px] font-medium text-emerald-700">
              <Printer size={13} /> Labels PDF
            </a>
          )}
        </div>
      </div>
      {showItems && (
        <div className="border-t border-gray-100 max-h-72 overflow-y-auto divide-y divide-gray-50">
          {b.items.map(it => {
            const cfg = ITEM_LABEL[it.status] ?? ITEM_LABEL.PENDING
            return (
              <div key={it.id} className="px-3 py-2 text-[12px]">
                <div className="flex items-center gap-2">
                  {it.status === 'RUNNING' ? <Loader2 size={12} className="animate-spin text-blue-500 shrink-0" />
                    : it.status === 'COMPLETED' ? <CheckCircle2 size={12} className="text-emerald-500 shrink-0" />
                    : it.status === 'FAILED' ? <XCircle size={12} className="text-red-500 shrink-0" />
                    : <Clock size={12} className="text-gray-300 shrink-0" />}
                  <span className="font-mono text-gray-700">{it.olmNumber != null ? `OLM-${it.olmNumber}` : it.amazonOrderId}</span>
                  <span className={clsx('ml-auto font-medium', cfg.cls)}>{cfg.label}</span>
                </div>
                {it.error && <p className="mt-0.5 pl-5 text-[11px] text-red-600 break-words">{it.error}</p>}
              </div>
            )
          })}
        </div>
      )}
      <AutoProcessBatchSummary run={run} batch={b} />
    </div>
  )
}

export default function MobileAutoShippingBatches() {
  const [entries, setEntries] = useState<AutoProcessFeedEntry[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [autoOn, setAutoOn] = useState<boolean | null>(null)
  const [activity, setActivity] = useState<AutoProcessActivity | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const inFlight = useRef(false)

  const load = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    setRefreshing(true)
    try {
      const [feedRes, statusRes] = await Promise.all([
        fetch(`/api/auto-process/feed?limit=${limit}`, { cache: 'no-store' }),
        fetch('/api/auto-process/status', { cache: 'no-store' }).catch(() => null),
      ])
      if (!feedRes.ok) {
        const j = await feedRes.json().catch(() => ({})) as { error?: string }
        throw new Error(j.error ?? `HTTP ${feedRes.status}`)
      }
      const data = await feedRes.json() as { entries: AutoProcessFeedEntry[]; hasMore: boolean }
      setEntries(Array.isArray(data.entries) ? data.entries : [])
      setHasMore(!!data.hasMore)
      setError(null)
      setUpdatedAt(new Date())
      if (statusRes?.ok) {
        const s = await statusRes.json().catch(() => null) as { enabled?: boolean; activity?: AutoProcessActivity | null } | null
        if (s && typeof s.enabled === 'boolean') setAutoOn(s.enabled)
        if (s && s.activity !== undefined) setActivity(s.activity ?? null)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load')
    } finally {
      inFlight.current = false
      setRefreshing(false)
      setLoading(false)
    }
  }, [limit])
  useRegisterMobileRefresh(load)

  // The robot's live activity also counts — catches a cycle before its run row appears.
  const anyActive = entries.some(isEntryActive) || !!activity?.active

  // Live polling: fast while a batch/cycle is in progress, slower otherwise.
  // Paused while the page is hidden; refreshes immediately on return.
  useEffect(() => {
    load()
    let id: ReturnType<typeof setInterval> | null = null
    const start = () => { if (!id) id = setInterval(load, anyActive ? FAST_MS : SLOW_MS) }
    const stop = () => { if (id) { clearInterval(id); id = null } }
    const onVis = () => { if (document.visibilityState === 'visible') { load(); start() } else stop() }
    if (document.visibilityState === 'visible') start()
    document.addEventListener('visibilitychange', onVis)
    return () => { stop(); document.removeEventListener('visibilitychange', onVis) }
  }, [load, anyActive])

  const batchCount = entries.filter(e => e.kind === 'batch').length
  const runCount = entries.length - batchCount
  const activeCount = entries.filter(isEntryActive).length
  const shown = entries.filter(e => filter === 'all' || (filter === 'batches' ? e.kind === 'batch' : e.kind === 'run'))

  return (
    <div className="min-h-[100dvh] bg-gray-50 pb-[calc(env(safe-area-inset-bottom)+16px)]">
      <MobileHeader
        title="Auto Shipping Batches"
        subtitle={updatedAt ? `Live · updated ${updatedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}` : 'Live · Auto Process only'}
        right={
          <HeaderButton label="Refresh" onClick={load} disabled={refreshing}>
            <RefreshCw size={20} className={refreshing ? 'animate-spin' : undefined} />
          </HeaderButton>
        }
      />

      <div className="px-3 pt-3 space-y-3">
        {/* What the Auto Process robot is doing right now */}
        <AutoProcessActivityStatus activity={activity} variant="card" />

        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {autoOn != null && (
            <span className={clsx('inline-flex items-center gap-1 font-semibold px-2 py-1 rounded-full',
              autoOn ? 'bg-amber-100 text-amber-800' : 'bg-gray-200 text-gray-600')}>
              <Zap size={12} className={autoOn ? 'fill-amber-400 text-amber-600' : 'text-gray-500'} />
              Auto Process {autoOn ? 'ON' : 'OFF'}
            </span>
          )}
          {activeCount > 0 && (
            <span className="inline-flex items-center gap-1 font-semibold px-2 py-1 rounded-full bg-indigo-100 text-indigo-700">
              <RefreshCcw size={12} className="animate-spin" /> {activeCount} in progress
            </span>
          )}
          <span className="text-gray-500">Manual batches are not shown.</span>
        </div>

        <Segmented<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { key: 'all', label: `All (${entries.length})` },
            { key: 'batches', label: `Batches (${batchCount})` },
            { key: 'runs', label: `No batch (${runCount})` },
          ]}
        />

        {error && (
          <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-[13px] text-red-700">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <span className="min-w-0 break-words">Couldn&apos;t refresh: {error}{entries.length > 0 && ' — showing last loaded data.'}</span>
          </div>
        )}

        {loading && entries.length === 0 ? (
          <div className="flex items-center justify-center gap-2 text-sm text-gray-500 py-16">
            <Loader2 size={16} className="animate-spin" /> Loading Auto Process activity…
          </div>
        ) : shown.length === 0 && !error ? (
          <div className="text-center py-16">
            <Tag size={28} className="mx-auto text-gray-300 mb-2" />
            <p className="text-sm font-medium text-gray-600">
              {entries.length === 0 ? 'No Auto Process activity yet.' : filter === 'batches' ? 'No auto label batches in this list.' : 'No cycles without a batch in this list.'}
            </p>
            <p className="text-xs text-gray-400 mt-0.5">Batches and cycles started by Auto Process will appear here live.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {shown.map(e => (
              <div key={e.run.id}>
                <p className="px-1 mb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                  {e.kind === 'batch' ? 'Auto label batch' : 'Auto Process cycle · no label batch'}
                </p>
                {e.kind === 'batch' ? <AutoBatchCard entry={e} /> : <AutoProcessRunCard run={e.run} />}
              </div>
            ))}
          </div>
        )}

        {hasMore && limit < MAX && (
          <button type="button" onClick={() => setLimit(l => Math.min(MAX, l + PAGE))}
            className="w-full min-h-[44px] rounded-xl border border-gray-300 bg-white text-sm font-semibold text-gray-700 active:bg-gray-100">
            Show older
          </button>
        )}
      </div>
    </div>
  )
}
