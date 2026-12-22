'use client'
/**
 * Auto Process pieces for the Shipping Batches tab (desktop + mobile, which
 * reuses ShippingBatchesView):
 *   - AutoProcessedBadge       — lightning bolt + "Auto Processed" mark
 *   - AutoProcessBatchSummary  — post-completion cycle summary + per-order
 *                                decision trail ("how it decided") + label results
 *   - AutoProcessRunCard       — card for a cycle that started no label batch
 * Layout is single-column / wrapping so it reads on a phone.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { clsx } from 'clsx'
import {
  Zap, ChevronDown, ChevronUp, Loader2, CheckCircle2, XCircle, AlertCircle, Clock, RefreshCcw, Ban,
} from 'lucide-react'
import {
  OUTCOME_LABELS, PRESET_SOURCE_LABELS, SKIP_CATEGORY_LABELS,
  type AutoProcessOrderDecision, type AutoProcessRunBrief, type AutoProcessRunDetail,
  type AutoProcessRunStatus, type SkipCategory,
} from '@/lib/auto-process/run-types'

const money = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : `$${n.toFixed(2)}`)

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return isNaN(d.getTime()) ? '—' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
}

function fmtDuration(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a || !b) return null
  const ms = new Date(b).getTime() - new Date(a).getTime()
  if (!Number.isFinite(ms) || ms < 0) return null
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

const orderLabel = (d: { olmNumber: number | null; amazonOrderId: string }) =>
  d.olmNumber != null ? `OLM-${d.olmNumber}` : d.amazonOrderId

export function AutoProcessedBadge({ className }: { className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 whitespace-nowrap', className)}
      title="Started automatically by Auto Process">
      <Zap size={10} className="fill-emerald-400 text-emerald-600" /> Auto Processed
    </span>
  )
}

const RUN_STATUS_PILL: Record<AutoProcessRunStatus, { label: string; cls: string }> = {
  RUNNING:   { label: 'Running',   cls: 'bg-indigo-100 text-indigo-700' },
  COMPLETED: { label: 'Completed', cls: 'bg-emerald-100 text-emerald-700' },
  FAILED:    { label: 'Failed',    cls: 'bg-red-100 text-red-700' },
  ABORTED:   { label: 'Aborted',   cls: 'bg-gray-200 text-gray-700' },
}

const OUTCOME_CLS: Record<AutoProcessOrderDecision['outcome'], string> = {
  batched:     'bg-emerald-100 text-emerald-700',
  skipped:     'bg-amber-100 text-amber-800',
  not_flagged: 'bg-gray-100 text-gray-600',
  pending:     'bg-gray-100 text-gray-600',
  left_queue:  'bg-gray-100 text-gray-600',
}

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: 'good' | 'bad' | 'warn' }) {
  return (
    <div className="rounded-md bg-gray-50 px-2 py-1.5 min-w-0">
      <div className="text-[9px] font-semibold uppercase tracking-wide text-gray-400 truncate">{label}</div>
      <div className={clsx('text-sm font-semibold tabular-nums truncate',
        tone === 'good' ? 'text-emerald-700' : tone === 'bad' ? 'text-red-600' : tone === 'warn' ? 'text-amber-700' : 'text-gray-800')}>
        {value}
      </div>
    </div>
  )
}

/** Cycle-level numbers. `labels` is passed for a run linked to a batch. */
function RunCounts({ run, labels }: { run: AutoProcessRunBrief; labels?: { completed: number; failed: number; total: number } }) {
  const s = run.summary
  const dur = fmtDuration(run.startedAt, run.finishedAt)
  const reasons = Object.entries(s?.skipReasons ?? {}).filter(([, n]) => (n ?? 0) > 0) as [SkipCategory, number][]
  return (
    <div className="space-y-2">
      <div className="text-[11px] text-gray-600 flex flex-wrap gap-x-3 gap-y-0.5">
        <span><span className="text-gray-400">Started</span> {fmtTime(run.startedAt)}</span>
        <span><span className="text-gray-400">Finished</span> {run.finishedAt ? fmtTime(run.finishedAt) : 'still running…'}{dur && <span className="text-gray-400"> ({dur})</span>}</span>
      </div>
      <div className={clsx('text-[11px] rounded-md px-2 py-1 flex items-start gap-1',
        !s?.refresh ? 'bg-gray-50 text-gray-500' : s.refresh.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700')}>
        {!s?.refresh ? <Clock size={12} className="mt-px shrink-0" />
          : s.refresh.ok ? <CheckCircle2 size={12} className="mt-px shrink-0" /> : <XCircle size={12} className="mt-px shrink-0" />}
        <span className="min-w-0 break-words">
          <span className="font-semibold">ShipStation refresh: </span>
          {!s?.refresh ? 'not reached' : s.refresh.ok ? (s.refresh.message || 'OK') : (s.refresh.message || 'failed')}
        </span>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
        <Stat label="Candidates" value={s?.candidates ?? 0} />
        <Stat label="Presets applied" value={s?.presetsApplied ?? 0} />
        <Stat label="Rate shopped" value={s?.ordersRateShopped ?? 0} />
        <Stat label="Rate shop fails" value={s?.rateShopFailures ?? 0} tone={(s?.rateShopFailures ?? 0) > 0 ? 'bad' : undefined} />
        <Stat label="Batched" value={s?.ordersBatched ?? 0} tone={(s?.ordersBatched ?? 0) > 0 ? 'good' : undefined} />
        <Stat label="Skipped" value={s?.skipped ?? 0} tone={(s?.skipped ?? 0) > 0 ? 'warn' : undefined} />
      </div>
      {labels && (
        <div className="grid grid-cols-3 gap-1.5">
          <Stat label="Labels bought" value={labels.completed} tone={labels.completed > 0 ? 'good' : undefined} />
          <Stat label="Labels failed" value={labels.failed} tone={labels.failed > 0 ? 'bad' : undefined} />
          <Stat label="Labels pending" value={Math.max(0, labels.total - labels.completed - labels.failed)} />
        </div>
      )}
      {reasons.length > 0 && (
        <div className="flex flex-wrap gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 mr-0.5 self-center">Skipped by reason</span>
          {reasons.map(([cat, n]) => (
            <span key={cat} className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
              {SKIP_CATEGORY_LABELS[cat] ?? cat}: <span className="font-semibold">{n}</span>
            </span>
          ))}
        </div>
      )}
      {run.error && (
        <div className="text-[11px] rounded-md bg-red-50 text-red-700 px-2 py-1 flex items-start gap-1">
          <AlertCircle size={12} className="mt-px shrink-0" /><span className="min-w-0 break-words">{run.error}</span>
        </div>
      )}
    </div>
  )
}

function LabelResultPill({ r }: { r: AutoProcessRunDetail['labelResults'][string] | undefined }) {
  if (!r) return null
  const cfg = r.status === 'COMPLETED' ? { t: 'Label bought', c: 'bg-emerald-100 text-emerald-700' }
    : r.status === 'FAILED' ? { t: 'Label failed', c: 'bg-red-100 text-red-700' }
    : r.status === 'RUNNING' ? { t: 'Buying label…', c: 'bg-indigo-100 text-indigo-700' }
    : { t: 'Label queued', c: 'bg-gray-100 text-gray-600' }
  return <span className={clsx('text-[10px] font-semibold px-1.5 py-0.5 rounded-full whitespace-nowrap', cfg.c)}>{cfg.t}</span>
}

function DecisionRow({ d, label }: { d: AutoProcessOrderDecision; label: AutoProcessRunDetail['labelResults'][string] | undefined }) {
  const [open, setOpen] = useState(false)
  const rateText = d.rateAmount != null || d.rateService
    ? `${money(d.rateAmount)} ${[d.rateCarrier, d.rateService].filter(Boolean).join(' · ')}`.trim()
    : d.rateShopped ? 'no rate' : 'not rate shopped'
  return (
    <div className="px-3 py-2 text-[11px]">
      <button type="button" onClick={() => setOpen(o => !o)} className="w-full text-left">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono font-semibold text-gray-800">{orderLabel(d)}</span>
          <span className={clsx('text-[10px] font-semibold px-1.5 py-0.5 rounded-full', OUTCOME_CLS[d.outcome])}>{OUTCOME_LABELS[d.outcome] ?? d.outcome}</span>
          <LabelResultPill r={label} />
          <span className="ml-auto text-gray-400">{open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}</span>
        </div>
        <div className="mt-1 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 text-gray-600">
          <div className="min-w-0 break-words">
            <span className="text-gray-400">Preset </span>
            {d.presetName ? <span className="font-medium text-gray-700">{d.presetName}</span> : <span className="italic">none</span>}
            {d.presetName && <span className="text-gray-400"> — {PRESET_SOURCE_LABELS[d.presetSource] ?? d.presetSource}</span>}
          </div>
          <div className="min-w-0 break-words"><span className="text-gray-400">Winning rate </span>{rateText}</div>
          {d.presetName && (
            <div className="min-w-0 break-words sm:col-span-2">
              <span className="text-gray-400">Rules at decision </span>
              {d.presetIncluded === false ? 'preset not enabled for Auto Process'
                : d.presetIncluded == null ? '—'
                : <>max {money(d.maxRate)} · allowed: {d.allowedServices && d.allowedServices.length > 0 ? d.allowedServices.join(', ') : 'none configured'}</>}
            </div>
          )}
          {d.skipReason && (
            <div className="min-w-0 break-words sm:col-span-2 text-amber-800">
              <span className="text-gray-400">Skip reason </span>
              {d.skipCategory && <span className="font-medium">{SKIP_CATEGORY_LABELS[d.skipCategory] ?? d.skipCategory}: </span>}
              {d.skipReason}
            </div>
          )}
          {label?.status === 'FAILED' && label.error && (
            <div className="min-w-0 break-words sm:col-span-2 text-red-600"><span className="text-gray-400">Label error </span>{label.error}</div>
          )}
        </div>
      </button>
      {open && d.trail.length > 0 && (
        <ol className="mt-1.5 ml-1 border-l-2 border-amber-200 pl-2 space-y-0.5 text-gray-600">
          {d.trail.map((t, i) => <li key={i} className="break-words">{t}</li>)}
        </ol>
      )}
    </div>
  )
}

type Filter = 'all' | 'batched' | 'skipped' | 'other'

/** Per-order decision list, fetched on demand from /api/auto-process/runs/[id]. */
function RunDecisions({ runId, refreshKey, live }: { runId: string; refreshKey: string; live: boolean }) {
  const [detail, setDetail] = useState<AutoProcessRunDetail | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')

  const load = useCallback(() => {
    fetch(`/api/auto-process/runs/${runId}`)
      .then(r => r.ok ? r.json() : r.json().then((j: { error?: string }) => Promise.reject(new Error(j.error ?? String(r.status)))))
      .then((d: AutoProcessRunDetail) => { setDetail(d); setErr(null) })
      .catch(e => setErr(e instanceof Error ? e.message : 'Failed to load'))
  }, [runId])

  // Reload when the batch/run progresses (label results are live) and poll
  // while it's still active.
  useEffect(() => { load() }, [load, refreshKey])
  useEffect(() => {
    if (!live) return
    const id = setInterval(load, 5000)
    return () => clearInterval(id)
  }, [live, load])

  const decisions = useMemo(() => detail?.decisions ?? [], [detail])
  const counts = useMemo(() => ({
    all: decisions.length,
    batched: decisions.filter(d => d.outcome === 'batched').length,
    skipped: decisions.filter(d => d.outcome === 'skipped').length,
    other: decisions.filter(d => d.outcome !== 'batched' && d.outcome !== 'skipped').length,
  }), [decisions])
  const shown = decisions.filter(d =>
    filter === 'all' ? true : filter === 'other' ? (d.outcome !== 'batched' && d.outcome !== 'skipped') : d.outcome === filter)

  if (err && !detail) return <div className="px-3 py-2 text-[11px] text-red-600 flex items-center gap-1"><AlertCircle size={12} /> {err}</div>
  if (!detail) return <div className="px-3 py-3 text-[11px] text-gray-400 flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Loading decisions…</div>
  if (decisions.length === 0) return <div className="px-3 py-2 text-[11px] text-gray-400 italic">No orders were considered in this cycle.</div>

  return (
    <div>
      <div className="flex flex-wrap gap-1 px-3 py-1.5 border-b border-gray-100">
        {(['all', 'batched', 'skipped', 'other'] as Filter[]).filter(f => f === 'all' || counts[f] > 0).map(f => (
          <button key={f} type="button" onClick={() => setFilter(f)}
            className={clsx('text-[10px] font-semibold px-2 py-0.5 rounded-full border',
              filter === f ? 'bg-amber-500 border-amber-500 text-white' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50')}>
            {f === 'all' ? 'All' : f === 'batched' ? 'Batched' : f === 'skipped' ? 'Skipped' : 'Other'} ({counts[f]})
          </button>
        ))}
        <span className="text-[10px] text-gray-400 self-center ml-auto">Tap an order for its decision trail</span>
      </div>
      <div className="max-h-96 overflow-y-auto divide-y divide-gray-100">
        {shown.map(d => <DecisionRow key={d.orderId} d={d} label={detail.labelResults[d.orderId]} />)}
      </div>
    </div>
  )
}

/**
 * Summary block for a batch card started by Auto Process. Robust summary is
 * shown expanded once the batch is done (completed or failed); while it's
 * active a compact line is shown that can be expanded.
 */
export function AutoProcessBatchSummary({ run, batch }: {
  run: AutoProcessRunBrief
  batch: { status: string; completed: number; failed: number; totalOrders: number }
}) {
  const batchDone = batch.status === 'COMPLETED' || batch.status === 'FAILED'
  const [open, setOpen] = useState(batchDone)
  const [showOrders, setShowOrders] = useState(false)
  // Auto-open the summary when the batch finishes while the tab is on screen.
  useEffect(() => { if (batchDone) setOpen(true) }, [batchDone])

  return (
    <div className="mx-3 mb-2 rounded-md border border-amber-200 bg-amber-50/40">
      <button type="button" onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-left">
        <Zap size={12} className="fill-amber-400 text-amber-600 shrink-0" />
        <span className="text-[11px] font-semibold text-amber-900">Auto Process summary</span>
        {!open && run.summary && (
          <span className="text-[10px] text-amber-800/80 truncate">
            {run.summary.candidates} candidates · {run.summary.ordersBatched} batched · {run.summary.skipped} skipped
          </span>
        )}
        <span className="ml-auto text-amber-700">{open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}</span>
      </button>
      {open && (
        <div className="px-2.5 pb-2 space-y-2 bg-white rounded-b-md border-t border-amber-100 pt-2">
          <RunCounts run={run} labels={{ completed: batch.completed, failed: batch.failed, total: batch.totalOrders }} />
          <div className="rounded-md border border-gray-200 overflow-hidden">
            <button type="button" onClick={() => setShowOrders(s => !s)}
              className="w-full flex items-center gap-1.5 px-3 py-1.5 bg-gray-50 text-[11px] font-semibold text-gray-700">
              How it decided — every order considered
              <span className="ml-auto text-gray-400">{showOrders ? <ChevronUp size={13} /> : <ChevronDown size={13} />}</span>
            </button>
            {showOrders && (
              <RunDecisions runId={run.id} live={!batchDone}
                refreshKey={`${batch.status}:${batch.completed}:${batch.failed}`} />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** Card for an Auto Process cycle that did not start a label batch. */
export function AutoProcessRunCard({ run }: { run: AutoProcessRunBrief }) {
  const [open, setOpen] = useState(false)
  const pill = RUN_STATUS_PILL[run.status] ?? RUN_STATUS_PILL.COMPLETED
  const s = run.summary
  const headline = run.status === 'RUNNING' ? 'Cycle in progress'
    : run.status === 'FAILED' ? (s?.refresh && !s.refresh.ok ? 'ShipStation refresh failed — no label batch' : 'Cycle failed — no label batch')
    : run.status === 'ABORTED' ? 'Stopped — no label batch'
    : (s?.candidates ?? 0) === 0 ? 'No orders in the queue — no label batch'
    : 'No qualifying orders — no label batch'
  return (
    <div className="rounded-lg border border-amber-200 bg-white">
      <button type="button" onClick={() => setOpen(o => !o)} className="w-full flex flex-wrap items-center gap-2 px-3 py-2 text-left">
        {run.status === 'RUNNING' ? <RefreshCcw size={14} className="animate-spin text-indigo-500 shrink-0" />
          : run.status === 'FAILED' ? <XCircle size={14} className="text-red-500 shrink-0" />
          : run.status === 'ABORTED' ? <Ban size={14} className="text-gray-500 shrink-0" />
          : <CheckCircle2 size={14} className="text-emerald-500 shrink-0" />}
        <span className={clsx('text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full', pill.cls)}>{pill.label}</span>
        <AutoProcessedBadge />
        <span className="text-[11px] text-gray-500">{fmtTime(run.startedAt)}</span>
        <span className="text-[11px] text-gray-700 min-w-0 truncate">{headline}</span>
        <span className="ml-auto text-xs tabular-nums text-gray-600 flex items-center gap-1">
          {s && <span>{s.candidates} cand. · {s.skipped} skipped</span>}
          {open ? <ChevronUp size={15} className="text-gray-400" /> : <ChevronDown size={15} className="text-gray-400" />}
        </span>
      </button>
      {open && (
        <div className="border-t border-amber-100 px-3 py-2 space-y-2">
          <RunCounts run={run} />
          <div className="rounded-md border border-gray-200 overflow-hidden">
            <div className="px-3 py-1.5 bg-gray-50 text-[11px] font-semibold text-gray-700">How it decided — every order considered</div>
            <RunDecisions runId={run.id} live={run.status === 'RUNNING'} refreshKey={`${run.status}:${run.finishedAt ?? ''}`} />
          </div>
        </div>
      )}
    </div>
  )
}
