'use client'

import { useCallback, useEffect, useState } from 'react'
import { Tag, RefreshCcw, Loader2, ExternalLink, AlertCircle, Search } from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'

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

export default function MFNNeedsLabelManager() {
  const [rows, setRows] = useState<NeedsLabelRow[]>([])
  const [lastSync, setLastSync] = useState<LastSync | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [windowDays, setWindowDays] = useState(7)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch(`/api/returns/needs-label?days=${windowDays}`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not load')
      setRows(data.returns ?? [])
      setLastSync(data.lastSync ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load')
    } finally {
      setLoading(false)
    }
  }, [windowDays])

  useEffect(() => { load() }, [load])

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

  const filtered = q.trim()
    ? rows.filter(r => {
        const hay = `${r.orderId} ${r.rmaId ?? ''} ${r.sku ?? ''} ${r.title ?? ''} ${r.returnReason ?? ''}`.toLowerCase()
        return hay.includes(q.trim().toLowerCase())
      })
    : rows

  return (
    <div className="h-full flex flex-col">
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

      <div className="px-4 sm:px-6 py-2 border-b border-gray-100 dark:border-gray-800 flex items-center gap-3 bg-gray-50/60 dark:bg-gray-900/40">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
          <input
            className="input !py-1.5 !pl-8 text-sm w-64 max-w-full"
            placeholder="Search order, RMA, SKU, reason…"
            value={q}
            onChange={e => setQ(e.target.value)}
          />
        </div>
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
            <p className="text-sm font-medium">{rows.length === 0 ? 'No returns need a label right now.' : 'No matches.'}</p>
          </div>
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
              {filtered.map(r => (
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
                    <span className={clsx('text-[10px] px-1.5 py-0.5 rounded font-semibold',
                      r.returnStatus === 'Approved' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-700')}>
                      {r.returnStatus === 'Approved' ? 'Needs label' : (r.returnStatus ?? '—')}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <a
                      href={`https://sellercentral.amazon.com/orders-v3/order/${r.orderId}`}
                      target="_blank" rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-amazon-blue hover:underline"
                    >
                      Open on Amazon <ExternalLink className="h-3 w-3" />
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
