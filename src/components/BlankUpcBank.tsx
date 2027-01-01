'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2, Upload } from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import { BLANK_UPC_STATUSES } from '@/lib/renewed-asin-requests/types'

const CARD = 'rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900'
const INPUT =
  'w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-amazon-blue/40'
const BTN_PRIMARY =
  'inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-amazon-blue hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50'
const BTN_SECONDARY =
  'inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50'

const STATUS_STYLES: Record<string, string> = {
  available: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  assigned: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  used: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  void: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
}

interface UpcRow {
  id: string
  upc: string
  status: string
  requestId: string | null
  request: { id: string; referenceAsin: string; status: string; newTitle: string | null } | null
  createdAt: string
}

export default function BlankUpcBank() {
  const [status, setStatus] = useState('all')
  const [rows, setRows] = useState<UpcRow[]>([])
  const [counts, setCounts] = useState({ available: 0, assigned: 0, used: 0, void: 0 })
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [importSummary, setImportSummary] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/blank-upcs?status=${encodeURIComponent(status)}`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not load UPC bank')
      setRows(Array.isArray(data.upcs) ? data.upcs : [])
      if (data.counts) setCounts(data.counts)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load UPC bank')
    } finally {
      setLoading(false)
    }
  }, [status])

  useEffect(() => { void load() }, [load])

  async function importText(payload: string) {
    setSaving(true)
    setImportSummary(null)
    try {
      const res = await fetch('/api/blank-upcs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: payload }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Import failed')
      const bits = [
        `${data.imported ?? 0} imported`,
        data.duplicatesInBank?.length ? `${data.duplicatesInBank.length} already in the bank` : null,
        data.duplicatesInFile?.length ? `${data.duplicatesInFile.length} duplicate in the paste` : null,
        data.invalid?.length ? `${data.invalid.length} invalid` : null,
      ].filter(Boolean)
      setImportSummary(bits.join(' · '))
      if (data.invalid?.length) {
        toast.error(`${data.invalid.length} UPC${data.invalid.length === 1 ? '' : 's'} failed validation`)
      } else {
        toast.success(`Imported ${data.imported ?? 0} UPC${data.imported === 1 ? '' : 's'}`)
      }
      setText('')
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Import failed')
    } finally {
      setSaving(false)
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return
    const payload = await file.text()
    await importText(payload)
  }

  async function voidUpc(id: string, upc: string) {
    if (!window.confirm(`Void UPC ${upc}? It will not be assigned to future requests.`)) return
    const res = await fetch(`/api/blank-upcs/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'void' }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || 'Could not void UPC')
      return
    }
    toast.success(`Voided ${upc}`)
    await load()
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link href="/renewed-asin-requests" className={BTN_SECONDARY}>Back to requests</Link>
        <span className="text-gray-500">Available {counts.available}</span>
        <span className="text-gray-500">Assigned {counts.assigned}</span>
        <span className="text-gray-500">Used {counts.used}</span>
        <span className="text-gray-500">Void {counts.void}</span>
      </div>

      <div className={clsx(CARD, 'p-4 space-y-3')}>
        <h2 className="text-sm font-semibold text-gray-800 dark:text-gray-100">Import blank UPCs</h2>
        <p className="text-xs text-gray-500">Paste one UPC-A per line, or upload a CSV. Codes must be 12 digits with a valid check digit. Duplicates are skipped.</p>
        <textarea
          value={text}
          onChange={e => setText(e.target.value)}
          rows={6}
          placeholder={'012345678905\n036000291452'}
          className={INPUT}
        />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={BTN_PRIMARY} disabled={saving || !text.trim()} onClick={() => importText(text)}>
            {saving ? <Loader2 size={14} className="animate-spin" /> : null}
            Import pasted UPCs
          </button>
          <label className={clsx(BTN_SECONDARY, 'cursor-pointer')}>
            <Upload size={14} /> CSV upload
            <input type="file" accept=".csv,.txt,text/csv,text/plain" className="hidden" onChange={e => { void onFile(e.target.files?.[0]); e.target.value = '' }} />
          </label>
        </div>
        {importSummary && <p className="text-xs text-gray-600 dark:text-gray-300">{importSummary}</p>}
      </div>

      <div className="flex items-center gap-2">
        <select
          value={status}
          onChange={e => setStatus(e.target.value)}
          className="h-9 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 text-sm"
        >
          <option value="all">All statuses</option>
          {BLANK_UPC_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className={clsx(CARD, 'overflow-x-auto')}>
        {loading ? (
          <div className="flex items-center gap-2 p-4 text-sm text-gray-500"><Loader2 size={14} className="animate-spin" /> Loading…</div>
        ) : rows.length === 0 ? (
          <p className="p-4 text-sm text-gray-500">No UPCs in this view.</p>
        ) : (
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-800 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-3 py-2">UPC</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Request</th>
                <th className="px-3 py-2">Imported</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
              {rows.map(row => (
                <tr key={row.id}>
                  <td className="px-3 py-2 font-mono">{row.upc}</td>
                  <td className="px-3 py-2">
                    <span className={clsx('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLES[row.status] ?? STATUS_STYLES.available)}>
                      {row.status}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {row.request ? (
                      <Link href={`/renewed-asin-requests/${row.request.id}`} className="text-amazon-blue hover:underline">
                        {row.request.referenceAsin}
                      </Link>
                    ) : '—'}
                  </td>
                  <td className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap">{new Date(row.createdAt).toLocaleString()}</td>
                  <td className="px-3 py-2 text-right">
                    {row.status !== 'used' && row.status !== 'void' && (
                      <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => voidUpc(row.id, row.upc)}>
                        Void
                      </button>
                    )}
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
