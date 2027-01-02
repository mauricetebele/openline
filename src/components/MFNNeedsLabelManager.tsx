'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Tag, RefreshCcw, Loader2, ExternalLink, AlertCircle, Search, CheckCircle2, Archive,
} from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import MFNNeedsLabelModal from '@/components/MFNNeedsLabelModal'

type LabelStatus = 'needs_label' | 'label_generated' | 'nori_uploading' | 'uploaded' | 'upload_failed'
type ArchiveTag = 'ignored' | 'label_uploaded'
type ViewTab = 'active' | 'archived'
type ArchiveFilter = 'all' | ArchiveTag

interface NeedsLabelRow {
  id: string
  orderId: string
  rmaId: string | null
  asin: string | null
  sku: string | null
  title: string | null
  quantity: number | null
  returnReason: string | null
  returnStatus: string | null
  resolution: string | null
  returnDate: string | null
  returnValue: string | null
  currency: string | null
  updatedAt: string
  sellerReturnLabelId?: string | null
  sellerReturnTracking?: string | null
  trackingNumber?: string | null
  labelStatus?: LabelStatus
  noriStatus?: string | null
  noriResult?: string | null
  archiveTag?: ArchiveTag | null
  needsLabelIgnoredAt?: string | null
  needsLabelIgnoredBy?: string | null
  sellerReturnLabelUploadedAt?: string | null
  sellerReturnTrackingStatus?: string | null
  sellerReturnTrackingCheckedAt?: string | null
}
interface LastSync {
  status: string
  startedAt: string
  completedAt: string | null
  totalUpserted: number
  errorMessage: string | null
}

function fmtDate(iso: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
function fmtDateTime(iso: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function upsTrackUrl(tracking: string) {
  return `https://www.ups.com/track?tracknum=${encodeURIComponent(tracking)}`
}

function rowTracking(r: NeedsLabelRow) {
  return r.sellerReturnTracking || r.trackingNumber || null
}

const STATUS_LABEL: Record<LabelStatus, string> = {
  needs_label: 'Needs label',
  label_generated: 'Label generated',
  nori_uploading: 'Nori uploading…',
  uploaded: 'Uploaded',
  upload_failed: 'Upload failed',
}

const STATUS_CLASS: Record<LabelStatus, string> = {
  needs_label: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  label_generated: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  nori_uploading: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300',
  uploaded: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  upload_failed: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
}

export default function MFNNeedsLabelManager() {
  const [tab, setTab] = useState<ViewTab>('active')
  const [rows, setRows] = useState<NeedsLabelRow[]>([])
  const [archivedCount, setArchivedCount] = useState(0)
  const [lastSync, setLastSync] = useState<LastSync | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [archiveFilter, setArchiveFilter] = useState<ArchiveFilter>('all')
  const [windowDays, setWindowDays] = useState(7)
  const [modalId, setModalId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [refreshingId, setRefreshingId] = useState<string | null>(null)

  const load = useCallback(async (opts?: { quiet?: boolean; view?: ViewTab }) => {
    const view = opts?.view ?? tab
    if (!opts?.quiet) setError(null)
    try {
      const params = new URLSearchParams({ days: String(windowDays) })
      if (view === 'archived') params.set('view', 'archived')
      const res = await fetch(`/api/returns/needs-label?${params}`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not load')
      setRows(data.returns ?? [])
      setArchivedCount(typeof data.archivedCount === 'number' ? data.archivedCount : 0)
      setLastSync(data.lastSync ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load')
    } finally {
      setLoading(false)
    }
  }, [windowDays, tab])

  useEffect(() => { setLoading(true); load() }, [load])

  const uploading = tab === 'active' && rows.some(r => r.labelStatus === 'nori_uploading')
  useEffect(() => {
    if (!uploading) return
    const t = setInterval(() => { load({ quiet: true }) }, 5000)
    return () => clearInterval(t)
  }, [uploading, load])

  useEffect(() => {
    if (tab !== 'archived' || loading) return
    let cancelled = false
    fetch('/api/returns/needs-label/tracking-refresh', { method: 'POST' })
      .then(async res => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok || cancelled || data.skipped) return
        if ((data.refreshed ?? 0) > 0) await load({ quiet: true, view: 'archived' })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [tab, loading, load])

  async function runSync() {
    setSyncing(true)
    try {
      const res = await fetch('/api/returns/needs-label/sync', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Sync failed')
      if (data.errors?.length) toast.error(`Sync finished with errors: ${data.errors[0]}`)
      else toast.success(`Synced — ${data.upserted} returns refreshed`)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Sync failed')
    } finally {
      setSyncing(false)
    }
  }

  async function resend(id: string) {
    setBusyId(id)
    try {
      const res = await fetch(`/api/returns/needs-label/${id}/resend`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not re-send to Nori')
      toast.success(data.deduped ? 'Nori is already uploading this label' : 'Re-sent to Nori')
      await load({ quiet: true })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not re-send to Nori')
    } finally {
      setBusyId(null)
    }
  }

  async function ignoreRow(r: NeedsLabelRow) {
    if (!confirm(`Ignore order ${r.orderId}? It will move to Archived and be tagged Ignored. You can restore it later.`)) return
    setBusyId(r.id)
    try {
      const res = await fetch(`/api/returns/needs-label/${r.id}/ignore`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not ignore')
      toast.success('Moved to Archived — Ignored')
      await load({ quiet: true })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not ignore')
    } finally {
      setBusyId(null)
    }
  }

  async function restoreRow(r: NeedsLabelRow) {
    if (!confirm(`Restore order ${r.orderId} to the Needs Label list?`)) return
    setBusyId(r.id)
    try {
      const res = await fetch(`/api/returns/needs-label/${r.id}/restore`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not restore')
      toast.success('Restored to Needs Label')
      await load({ quiet: true, view: 'archived' })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not restore')
    } finally {
      setBusyId(null)
    }
  }

  async function refreshTracking(id: string) {
    setRefreshingId(id)
    try {
      const res = await fetch(`/api/returns/needs-label/${id}/tracking`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Tracking refresh failed')
      setRows(prev => prev.map(r => r.id === id
        ? {
            ...r,
            sellerReturnTrackingStatus: data.sellerReturnTrackingStatus ?? r.sellerReturnTrackingStatus,
            sellerReturnTrackingCheckedAt: data.sellerReturnTrackingCheckedAt ?? r.sellerReturnTrackingCheckedAt,
          }
        : r))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Tracking refresh failed')
    } finally {
      setRefreshingId(null)
    }
  }

  const searched = q.trim()
    ? rows.filter(r => {
        const hay = `${r.orderId} ${r.rmaId ?? ''} ${r.sku ?? ''} ${r.title ?? ''} ${r.returnReason ?? ''} ${r.sellerReturnTracking ?? ''} ${r.trackingNumber ?? ''} ${r.sellerReturnTrackingStatus ?? ''}`.toLowerCase()
        return hay.includes(q.trim().toLowerCase())
      })
    : rows

  const filtered = tab === 'archived' && archiveFilter !== 'all'
    ? searched.filter(r => r.archiveTag === archiveFilter)
    : searched

  return (
    <div className="h-full flex flex-col">
      {modalId && (
        <MFNNeedsLabelModal
          returnId={modalId}
          onClose={() => setModalId(null)}
          onDone={(data) => {
            if (data.noriDispatched === false) {
              toast.error(data.noriError || 'Label generated, but Nori could not be reached. Use Re-send to Nori.')
            } else {
              toast.success('Label generated — Nori is uploading it to Seller Central')
            }
            load({ quiet: true })
          }}
        />
      )}

      <div className="border-b border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-950 px-4 sm:px-6 py-3 flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <Tag className="h-5 w-5 text-amazon-blue" /> MFN Needs Label
          </h1>
          <p className="text-xs text-gray-500 mt-0.5">
            Auto-authorized returns from the last 7 days still awaiting a seller-provided label (matches Seller Central&rsquo;s Pending Label). Upload a label on Amazon or they may issue a returnless refund.
          </p>
        </div>
        <div className="ml-auto flex items-center gap-3">
          {tab === 'active' && (
            <label className="text-xs text-gray-500 inline-flex items-center gap-1.5">
              Window
              <select
                className="input !py-1 !px-1.5 text-xs !w-auto"
                value={windowDays}
                onChange={e => setWindowDays(Number(e.target.value))}
                title="Amazon auto-refunds unlabeled returns after 7 days"
              >
                {[7, 10, 14, 30].map(d => <option key={d} value={d}>{d} days</option>)}
              </select>
            </label>
          )}
          <span className="text-xs text-gray-500 hidden sm:inline">
            Last sync: {fmtDateTime(lastSync?.completedAt ?? lastSync?.startedAt ?? null)}
            {lastSync?.status === 'FAILED' && <span className="text-red-600"> (failed)</span>}
          </span>
          <button
            type="button"
            onClick={runSync}
            disabled={syncing}
            className="btn-primary !py-1.5 !px-3 text-sm disabled:opacity-60"
          >
            {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCcw className="h-4 w-4" />}
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      </div>

      <div className="px-4 sm:px-6 pt-2 border-b border-gray-100 dark:border-gray-800 flex items-center gap-1 bg-white dark:bg-gray-950">
        <button
          type="button"
          onClick={() => { setTab('active'); setArchiveFilter('all') }}
          className={clsx(
            'px-3 py-2 text-sm font-medium border-b-2 -mb-px',
            tab === 'active'
              ? 'border-amazon-blue text-amazon-blue'
              : 'border-transparent text-gray-500 hover:text-gray-800 dark:hover:text-gray-200',
          )}
        >
          Needs Label
        </button>
        <button
          type="button"
          onClick={() => setTab('archived')}
          className={clsx(
            'px-3 py-2 text-sm font-medium border-b-2 -mb-px inline-flex items-center gap-1.5',
            tab === 'archived'
              ? 'border-amazon-blue text-amazon-blue'
              : 'border-transparent text-gray-500 hover:text-gray-800 dark:hover:text-gray-200',
          )}
        >
          <Archive className="h-3.5 w-3.5" />
          Archived
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300">
            {archivedCount}
          </span>
        </button>
      </div>

      <div className="px-4 sm:px-6 py-2 border-b border-gray-100 dark:border-gray-800 flex flex-wrap items-center gap-3 bg-gray-50/60 dark:bg-gray-900/40">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
          <input
            className="input !py-1.5 !pl-8 text-sm w-64 max-w-full"
            placeholder="Search order, RMA, SKU, reason…"
            value={q}
            onChange={e => setQ(e.target.value)}
          />
        </div>
        {tab === 'archived' && (
          <label className="text-xs text-gray-500 inline-flex items-center gap-1.5">
            Tag
            <select
              className="input !py-1 !px-1.5 text-xs !w-auto"
              value={archiveFilter}
              onChange={e => setArchiveFilter(e.target.value as ArchiveFilter)}
            >
              <option value="all">All</option>
              <option value="ignored">Ignored</option>
              <option value="label_uploaded">Label Uploaded</option>
            </select>
          </label>
        )}
        <span className="text-xs text-gray-500">{filtered.length} of {rows.length} return{rows.length === 1 ? '' : 's'}</span>
      </div>

      <div className="flex-1 overflow-auto px-0">
        {loading ? (
          <div className="flex items-center justify-center gap-2 text-gray-500 py-20">
            <Loader2 className="h-5 w-5 animate-spin" /> Loading…
          </div>
        ) : error ? (
          <div className="m-4 card p-4 text-sm text-red-800 bg-red-50 border-red-200 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" /> {error}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center text-gray-500">
            <Tag className="h-8 w-8 text-gray-300 mb-3" />
            <p className="text-sm font-medium">
              {rows.length === 0
                ? (tab === 'archived' ? 'No archived returns.' : 'No returns need a label right now.')
                : 'No matches.'}
            </p>
          </div>
        ) : tab === 'archived' ? (
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-900/40 text-left text-xs uppercase tracking-wide text-gray-500 sticky top-0">
              <tr>
                <th className="px-4 py-2 font-semibold">Return date</th>
                <th className="px-4 py-2 font-semibold">Order</th>
                <th className="px-4 py-2 font-semibold">RMA</th>
                <th className="px-4 py-2 font-semibold">SKU</th>
                <th className="px-4 py-2 font-semibold">Reason</th>
                <th className="px-4 py-2 font-semibold">Tag</th>
                <th className="px-4 py-2 font-semibold">Tracking</th>
                <th className="px-4 py-2 font-semibold"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(r => {
                const tracking = rowTracking(r)
                const uploaded = r.archiveTag === 'label_uploaded'
                return (
                  <tr key={r.id} className="border-t border-gray-100 dark:border-gray-800 hover:bg-gray-50/80 dark:hover:bg-gray-900/30">
                    <td className="px-4 py-2.5 whitespace-nowrap text-gray-600 dark:text-gray-400">{fmtDate(r.returnDate)}</td>
                    <td className="px-4 py-2.5 font-mono text-xs">{r.orderId}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-gray-500">{r.rmaId ?? '—'}</td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-gray-800 dark:text-gray-200">{r.sku ?? '—'}</div>
                      {r.title && <div className="text-xs text-gray-400 truncate max-w-xs">{r.title}</div>}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-gray-600 dark:text-gray-400">{(r.returnReason ?? '').replace(/^CR-/, '')}</td>
                    <td className="px-4 py-2.5">
                      {uploaded ? (
                        <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded font-semibold bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300">
                          <CheckCircle2 className="h-3 w-3" /> Label Uploaded
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300">
                          Ignored
                        </span>
                      )}
                      {!uploaded && (r.needsLabelIgnoredBy || r.needsLabelIgnoredAt) && (
                        <div className="text-[10px] text-gray-400 mt-0.5">
                          {r.needsLabelIgnoredBy ? `by ${r.needsLabelIgnoredBy}` : ''}
                          {r.needsLabelIgnoredAt ? ` · ${fmtDateTime(r.needsLabelIgnoredAt)}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {uploaded && tracking ? (
                        <div className="space-y-0.5">
                          <a
                            href={upsTrackUrl(tracking)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-mono text-amazon-blue hover:underline"
                          >
                            {tracking} <ExternalLink className="h-3 w-3" />
                          </a>
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] text-gray-600 dark:text-gray-300">
                              {r.sellerReturnTrackingStatus || 'Status not checked yet'}
                            </span>
                            <button
                              type="button"
                              onClick={() => refreshTracking(r.id)}
                              disabled={refreshingId === r.id}
                              className="p-1 rounded text-gray-400 hover:text-amazon-blue disabled:opacity-40"
                              title="Refresh UPS tracking status"
                            >
                              {refreshingId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCcw className="h-3 w-3" />}
                            </button>
                          </div>
                          {r.sellerReturnTrackingCheckedAt && (
                            <div className="text-[10px] text-gray-400">Checked {fmtDateTime(r.sellerReturnTrackingCheckedAt)}</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-gray-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <div className="flex flex-col sm:flex-row sm:items-center gap-1.5">
                        {!uploaded && (
                          <button
                            type="button"
                            onClick={() => restoreRow(r)}
                            disabled={busyId === r.id}
                            className="btn-primary !py-1 !px-2 text-xs disabled:opacity-60"
                          >
                            {busyId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                            Unignore / Restore
                          </button>
                        )}
                        {r.sellerReturnLabelId && (
                          <a
                            href={`/api/returns/needs-label/${r.id}/label?download=1`}
                            className="text-xs text-amazon-blue hover:underline"
                          >
                            Download label
                          </a>
                        )}
                        <a
                          href={`https://sellercentral.amazon.com/orders-v3/order/${r.orderId}`}
                          target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-amazon-blue hover:underline"
                        >
                          Open on Amazon <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-900/40 text-left text-xs uppercase tracking-wide text-gray-500 sticky top-0">
              <tr>
                <th className="px-4 py-2 font-semibold">Return date</th>
                <th className="px-4 py-2 font-semibold">Order</th>
                <th className="px-4 py-2 font-semibold">RMA</th>
                <th className="px-4 py-2 font-semibold">SKU</th>
                <th className="px-4 py-2 font-semibold">Reason</th>
                <th className="px-4 py-2 font-semibold">Status</th>
                <th className="px-4 py-2 font-semibold"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(r => {
                const status: LabelStatus = r.labelStatus ?? (r.returnStatus === 'Approved' ? 'needs_label' : 'needs_label')
                const pending = status === 'nori_uploading' || busyId === r.id
                const hasLabel = Boolean(r.sellerReturnLabelId)
                return (
                  <tr key={r.id} className="border-t border-gray-100 dark:border-gray-800 hover:bg-gray-50/80 dark:hover:bg-gray-900/30">
                    <td className="px-4 py-2.5 whitespace-nowrap text-gray-600 dark:text-gray-400">{fmtDate(r.returnDate)}</td>
                    <td className="px-4 py-2.5 font-mono text-xs">{r.orderId}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-gray-500">{r.rmaId ?? '—'}</td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-gray-800 dark:text-gray-200">{r.sku ?? '—'}</div>
                      {r.title && <div className="text-xs text-gray-400 truncate max-w-xs">{r.title}</div>}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-gray-600 dark:text-gray-400">{(r.returnReason ?? '').replace(/^CR-/, '')}</td>
                    <td className="px-4 py-2.5">
                      <span className={clsx('text-[10px] px-1.5 py-0.5 rounded font-semibold', STATUS_CLASS[status])}>
                        {status === 'needs_label' && r.returnStatus && r.returnStatus !== 'Approved'
                          ? r.returnStatus
                          : STATUS_LABEL[status]}
                      </span>
                      {r.sellerReturnTracking && (
                        <div className="text-[10px] font-mono text-gray-400 mt-0.5">{r.sellerReturnTracking}</div>
                      )}
                      {status === 'upload_failed' && r.noriResult && (
                        <div className="text-[10px] text-red-600 dark:text-red-400 mt-0.5 max-w-[12rem] truncate" title={r.noriResult}>{r.noriResult}</div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <div className="flex flex-col sm:flex-row sm:items-center gap-1.5">
                        {hasLabel ? (
                          <button
                            type="button"
                            onClick={() => resend(r.id)}
                            disabled={pending || status === 'uploaded'}
                            className="btn-primary !py-1 !px-2 text-xs disabled:opacity-60"
                          >
                            {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                            {pending ? 'Nori uploading…' : 'Re-send to Nori'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setModalId(r.id)}
                            disabled={pending}
                            className="btn-primary !py-1 !px-2 text-xs disabled:opacity-60"
                          >
                            Generate & upload label
                          </button>
                        )}
                        {hasLabel && (
                          <a
                            href={`/api/returns/needs-label/${r.id}/label?download=1`}
                            className="text-xs text-amazon-blue hover:underline"
                          >
                            Download label
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => ignoreRow(r)}
                          disabled={busyId === r.id}
                          className="btn-ghost !py-1 !px-2 text-xs border border-gray-200 dark:border-gray-700 disabled:opacity-60"
                        >
                          Ignore
                        </button>
                        <a
                          href={`https://sellercentral.amazon.com/orders-v3/order/${r.orderId}`}
                          target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-amazon-blue hover:underline"
                        >
                          Open on Amazon <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
