'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ExternalLink, Loader2, Plus, RefreshCw } from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import { hasUnansweredAmazonReply } from '@/lib/renewed-asin-requests/conversation'
import { amazonCaseUrl, amazonDpUrl, RENEWED_ASIN_REQUEST_STATUSES } from '@/lib/renewed-asin-requests/types'

const CARD = 'rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900'
const BTN_PRIMARY =
  'inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-amazon-blue hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50'
const BTN_SECONDARY =
  'inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'

const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  ready: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  sending_to_amazon: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  submitted_to_amazon: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  awaiting_seller_reply: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300',
  asin_created: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
}

const STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  ready: 'Ready',
  sending_to_amazon: 'Sending to Amazon',
  submitted_to_amazon: 'Submitted to Amazon',
  awaiting_seller_reply: 'Awaiting Seller Reply',
  asin_created: 'ASIN created',
  rejected: 'Rejected',
}

interface RequestRow {
  id: string
  status: string
  referenceAsin: string
  referenceTitle: string
  newTitle: string | null
  assignedUpc: string | null
  newAsin: string | null
  amazonCaseId: string | null
  imagesFromAsin: string | null
  internalSku: string | null
  createdAt: string
  updatedAt: string
  unansweredAmazonReply?: boolean
  events?: Array<{ action: string; detail: string | null; createdAt: string }>
}

export default function RenewedAsinRequestList() {
  const [status, setStatus] = useState('all')
  const [rows, setRows] = useState<RequestRow[]>([])
  const [availableUpcCount, setAvailableUpcCount] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshingId, setRefreshingId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/renewed-asin-requests?status=${encodeURIComponent(status)}`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not load requests')
      setRows(Array.isArray(data.requests) ? data.requests : [])
      setAvailableUpcCount(typeof data.availableUpcCount === 'number' ? data.availableUpcCount : null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load requests')
    } finally {
      setLoading(false)
    }
  }, [status])

  useEffect(() => { void load() }, [load])

  async function refreshCase(row: RequestRow) {
    const caseId = row.amazonCaseId?.trim()
    if (!caseId || refreshingId) return
    setRefreshingId(row.id)
    try {
      const res = await fetch(`/api/renewed-asin-requests/${row.id}/refresh`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not refresh case status')
      toast.success(`Nori is checking case ${caseId}…`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not refresh case status')
    } finally {
      setRefreshingId(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/renewed-asin-requests/new" className={BTN_PRIMARY}>
          <Plus size={14} /> New request
        </Link>
        <Link href="/renewed-asin-requests/upcs" className={BTN_SECONDARY}>
          UPC bank{availableUpcCount != null ? ` · ${availableUpcCount} available` : ''}
        </Link>
        <select
          value={status}
          onChange={e => setStatus(e.target.value)}
          className="h-9 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 text-sm"
        >
          <option value="all">All statuses</option>
          {RENEWED_ASIN_REQUEST_STATUSES.map(s => (
            <option key={s} value={s}>{STATUS_LABELS[s]}</option>
          ))}
        </select>
      </div>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      <div className={clsx(CARD, 'overflow-x-auto')}>
        {loading ? (
          <div className="flex items-center gap-2 p-4 text-sm text-gray-500">
            <Loader2 size={14} className="animate-spin" /> Loading…
          </div>
        ) : rows.length === 0 ? (
          <p className="p-4 text-sm text-gray-500 dark:text-gray-400">No Renewed ASIN requests yet.</p>
        ) : (
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-800 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Internal SKU</th>
                <th className="px-3 py-2">Reference ASIN</th>
                <th className="px-3 py-2">Title for the Newly Created ASIN</th>
                <th className="px-3 py-2">UPC</th>
                <th className="px-3 py-2">New ASIN</th>
                <th className="px-3 py-2">Amazon Case ID</th>
                <th className="px-3 py-2">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
              {rows.map(row => {
                const latestNote = row.events?.find(ev => ev.action === 'note' && ev.detail)?.detail ?? null
                const amazonReplied = row.unansweredAmazonReply ?? hasUnansweredAmazonReply(row.events)
                const caseId = row.amazonCaseId?.trim() || ''
                const refreshing = refreshingId === row.id
                return (
                <tr key={row.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/60 align-top">
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <Link href={`/renewed-asin-requests/${row.id}`} className={clsx('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLES[row.status] ?? STATUS_STYLES.draft)}>
                        {STATUS_LABELS[row.status] ?? row.status}
                      </Link>
                      {amazonReplied ? (
                        <span className="inline-flex rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-800 dark:bg-orange-900/40 dark:text-orange-300">
                          Amazon replied
                        </span>
                      ) : null}
                    </div>
                    {latestNote ? (
                      <div className="mt-1 min-w-[10rem] max-w-xs whitespace-normal break-words text-xs text-gray-500 dark:text-gray-400" title={latestNote}>
                        {latestNote}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 min-w-[8rem] whitespace-normal break-words font-mono">
                    {row.internalSku || '—'}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1">
                      <Link href={`/renewed-asin-requests/${row.id}`} className="font-mono text-amazon-blue hover:underline">
                        {row.referenceAsin}
                      </Link>
                      <a href={amazonDpUrl(row.referenceAsin)} target="_blank" rel="noreferrer" className="text-gray-400 hover:text-amazon-blue">
                        <ExternalLink size={12} />
                      </a>
                    </div>
                    <div className="min-w-[12rem] whitespace-normal break-words text-xs text-gray-500">{row.referenceTitle || '—'}</div>
                    {row.imagesFromAsin ? (
                      <div className="text-xs text-gray-500 dark:text-gray-400 font-mono">Images: {row.imagesFromAsin}</div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 min-w-[16rem] whitespace-normal break-words">{row.newTitle || '—'}</td>
                  <td className="px-3 py-2 font-mono whitespace-nowrap">{row.assignedUpc || '—'}</td>
                  <td className="px-3 py-2 font-mono whitespace-nowrap">{row.newAsin || '—'}</td>
                  <td className="px-3 py-2 font-mono">
                    {caseId ? (
                      <div className="flex items-center gap-1.5 whitespace-nowrap">
                        <a
                          href={amazonCaseUrl(caseId)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-amazon-blue hover:underline"
                          onClick={e => e.stopPropagation()}
                        >
                          {caseId}
                        </a>
                        <button
                          type="button"
                          title="Refresh status"
                          aria-label={`Refresh status for case ${caseId}`}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
                          disabled={refreshing}
                          onClick={e => {
                            e.preventDefault()
                            e.stopPropagation()
                            void refreshCase(row)
                          }}
                        >
                          {refreshing ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                        </button>
                      </div>
                    ) : '—'}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-xs text-gray-500">{new Date(row.updatedAt).toLocaleString()}</td>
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
