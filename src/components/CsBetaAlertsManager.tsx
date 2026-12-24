'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { clsx } from 'clsx'
import {
  Archive, ArchiveRestore, Bell, ExternalLink, Loader2, Sparkles,
} from 'lucide-react'
import { useRegisterMobileRefresh } from '@/components/mobile/MobileRefresh'

interface AlertRow {
  id: string
  threadId: string
  note: string
  escalatedByName: string
  escalatedByEmail: string
  archivedAt: string | null
  archivedByName: string | null
  createdAt: string
  thread?: {
    amazonOrderId: string | null
    buyerName: string | null
    buyerAlias: string
    subject: string | null
    summary: string | null
    status: string
    isSample: boolean
  }
}

const fmtDT = (iso: string) => new Date(iso).toLocaleString('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
})

function notifyAlertsChanged() {
  window.dispatchEvent(new Event('cs-beta-alerts-changed'))
}

export default function CsBetaAlertsManager({
  inboxHref = '/cs-beta',
}: {
  inboxHref?: string
}) {
  const [tab, setTab] = useState<'unarchived' | 'archived'>('unarchived')
  const [alerts, setAlerts] = useState<AlertRow[]>([])
  const [unarchivedCount, setUnarchivedCount] = useState(0)
  const [archivedCount, setArchivedCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback((opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true)
    const archived = tab === 'archived' ? '1' : '0'
    return fetch(`/api/cs-beta/alerts?archived=${archived}`)
      .then(async r => {
        const d = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(d.error || 'Could not load alerts')
        setAlerts(d.alerts ?? [])
        setUnarchivedCount(d.unarchivedCount ?? 0)
        setArchivedCount(d.archivedCount ?? 0)
        setError(null)
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Could not load alerts')
      })
      .finally(() => { if (!opts?.silent) setLoading(false) })
  }, [tab])

  useEffect(() => { load() }, [load])
  useRegisterMobileRefresh(() => load({ silent: true }))

  async function setArchived(id: string, archived: boolean) {
    setBusyId(id)
    setError(null)
    try {
      const res = await fetch(`/api/cs-beta/alerts/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(d.error || 'Could not update this alert')
        return
      }
      if (typeof d.unarchivedCount === 'number') setUnarchivedCount(d.unarchivedCount)
      notifyAlertsChanged()
      await load({ silent: true })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="min-w-0 max-w-full overflow-x-hidden p-3 sm:p-4 space-y-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <Bell size={18} className="text-amazon-blue shrink-0" /> CS Beta Alerts
            {unarchivedCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold">
                {unarchivedCount > 99 ? '99+' : unarchivedCount}
              </span>
            )}
          </h1>
          <p className="text-sm text-gray-500 mt-0.5 break-words">
            Threads escalated to admin. Archive an alert after it has been handled.
          </p>
        </div>
        <Link
          href={inboxHref}
          className="lg:ml-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] lg:h-8 lg:min-h-0 px-3 rounded-md border border-gray-300 text-sm lg:text-xs font-medium text-gray-700 hover:bg-gray-50"
        >
          <Sparkles size={14} /> Back to CS Beta
        </Link>
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setTab('unarchived')}
          className={clsx(
            'flex-1 lg:flex-none min-h-[44px] lg:min-h-0 px-3 lg:px-2.5 py-2 lg:py-1 rounded-md text-sm lg:text-xs font-medium',
            tab === 'unarchived' ? 'bg-amazon-blue text-white' : 'text-gray-500 bg-white border border-gray-200 lg:border-0 lg:bg-transparent',
          )}
        >
          Unarchived <span className="opacity-70">{unarchivedCount}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('archived')}
          className={clsx(
            'flex-1 lg:flex-none min-h-[44px] lg:min-h-0 px-3 lg:px-2.5 py-2 lg:py-1 rounded-md text-sm lg:text-xs font-medium',
            tab === 'archived' ? 'bg-amazon-blue text-white' : 'text-gray-500 bg-white border border-gray-200 lg:border-0 lg:bg-transparent',
          )}
        >
          Archived <span className="opacity-70">{archivedCount}</span>
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 break-words">{error}</div>
      )}

      <div className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden bg-white dark:bg-gray-900 divide-y divide-gray-100 dark:divide-gray-800">
        {loading ? (
          <div className="p-8 text-center text-gray-400"><Loader2 className="animate-spin inline" size={18} /></div>
        ) : alerts.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-400">
            {tab === 'archived' ? 'No archived alerts.' : 'No unarchived alerts.'}
          </div>
        ) : alerts.map(alert => {
          const buyer = alert.thread?.buyerName || alert.thread?.buyerAlias || 'Unknown buyer'
          const order = alert.thread?.amazonOrderId || 'No order number'
          const threadHref = `${inboxHref}?thread=${encodeURIComponent(alert.threadId)}`
          return (
            <div key={alert.id} className="p-3 sm:p-4 space-y-2 min-w-0">
              <div className="flex flex-wrap items-start gap-2 min-w-0">
                {alert.thread?.isSample && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 font-semibold">SAMPLE</span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-gray-900 dark:text-white break-words">{buyer}</div>
                  <div className="text-xs font-mono text-gray-500 break-all">{order}</div>
                </div>
                <div className="text-[11px] text-gray-400 shrink-0">{fmtDT(alert.createdAt)}</div>
              </div>
              <p className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap break-words">{alert.note}</p>
              <div className="text-[11px] text-gray-500 break-words">
                Escalated by {alert.escalatedByName} ({alert.escalatedByEmail})
                {alert.archivedAt && alert.archivedByName ? ` · Archived by ${alert.archivedByName}` : ''}
              </div>
              {(alert.thread?.summary || alert.thread?.subject) && (
                <div className="text-xs text-gray-500 break-words">{alert.thread.summary || alert.thread.subject}</div>
              )}
              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <Link
                  href={threadHref}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] lg:h-8 lg:min-h-0 px-3 rounded-md bg-amazon-blue text-white text-sm lg:text-xs font-medium hover:bg-blue-700"
                >
                  <ExternalLink size={14} /> Open thread
                </Link>
                {tab === 'unarchived' ? (
                  <button
                    type="button"
                    onClick={() => setArchived(alert.id, true)}
                    disabled={busyId === alert.id}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] lg:h-8 lg:min-h-0 px-3 rounded-md border border-gray-300 text-sm lg:text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    {busyId === alert.id ? <Loader2 size={14} className="animate-spin" /> : <Archive size={14} />}
                    Archive
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setArchived(alert.id, false)}
                    disabled={busyId === alert.id}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] lg:h-8 lg:min-h-0 px-3 rounded-md border border-gray-300 text-sm lg:text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    {busyId === alert.id ? <Loader2 size={14} className="animate-spin" /> : <ArchiveRestore size={14} />}
                    Unarchive
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
