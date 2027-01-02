'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link2, Unlink, Activity, Loader2, CheckCircle2, AlertCircle } from 'lucide-react'
import { clsx } from 'clsx'
import { useLanguage } from '@/context/LanguageContext'

type NoriAction = 'link' | 'unlink' | 'status'

interface ActionDef {
  action: NoriAction
  label: string
  icon: React.ElementType
  destructive?: boolean
}

const ACTIONS: ActionDef[] = [
  { action: 'link',                label: 'UPS Link',            icon: Link2 },
  { action: 'unlink',              label: 'UPS Unlink',          icon: Unlink, destructive: true },
  { action: 'status',              label: 'UPS Check Status',    icon: Activity },
]

const ACTION_LABELS: Record<string, string> = {
  ...Object.fromEntries(ACTIONS.map(a => [a.action, a.label])),
  // No button here any more (ShipStation refresh now lives on the fulfillment grid toolbar),
  // but keep the label so old Recent-requests rows still display.
  shipstation_refresh: 'ShipStation Refresh',
  // Order-scoped action (triggered from the Unshipped orders "Labels" modal, no button here).
  retrieve_labels: 'Retrieve labels',
  probe_asin_stock: 'Probe ASIN stock',
  renewed_asin_title: 'Renewed ASIN title',
  renewed_asin_submit: 'Renewed ASIN submit',
  renewed_asin_refresh: 'Renewed ASIN refresh',
  renewed_asin_reply: 'Renewed ASIN reply',
  mfn_return_label_upload: 'MFN return label upload',
}

const SUCCESS_MESSAGE = 'Request sent to Nori, results will show up in your Grok Bot chat'
const FALLBACK_ERROR = 'Failed to send request to Nori'
const LOAD_ERROR = 'Could not load recent requests'
const UNLINK_CONFIRM =
  'Are you sure you want to unlink the UPS account in Seller Central? This will disconnect UPS from your Amazon Seller Central account.'

const POLL_PENDING_MS = 5_000
const POLL_IDLE_MS = 30_000

type Result = { kind: 'success' | 'error'; message: string }

interface NoriRequestRow {
  id: string
  action: string
  status: string // pending | done | error
  result: string | null
  orderId?: string | null // Amazon order id for order-scoped actions (retrieve_labels)
  createdAt: string
  updatedAt: string
}

const STATUS_STYLES: Record<string, { label: string; className: string }> = {
  pending: {
    label: 'Pending',
    className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  },
  done: {
    label: 'Done',
    className: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  },
  error: {
    label: 'Error',
    className: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  },
}

export default function NoriControlPanel() {
  const { t } = useLanguage()
  const [pending, setPending] = useState<NoriAction | null>(null)
  const [result, setResult] = useState<Result | null>(null)

  const [requests, setRequests] = useState<NoriRequestRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState(false)
  // Bumped after each fetch so the polling effect re-evaluates its delay.
  const [fetchTick, setFetchTick] = useState(0)
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const rerunRef = useRef(false)

  const loadRequests = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) {
      // A fetch already in flight may predate the latest change — run again after it.
      rerunRef.current = true
      return
    }
    inFlightRef.current = true
    try {
      do {
        rerunRef.current = false
        try {
          const res = await fetch('/api/nori/requests', { cache: 'no-store' })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const data: { requests?: NoriRequestRow[] } = await res.json()
          if (!mountedRef.current) return
          setRequests(Array.isArray(data.requests) ? data.requests : [])
          setLoadError(false)
        } catch {
          if (mountedRef.current) setLoadError(true)
        }
      } while (rerunRef.current && mountedRef.current)
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) {
        setLoaded(true)
        setFetchTick(n => n + 1)
      }
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void loadRequests()
    return () => { mountedRef.current = false }
  }, [loadRequests])

  const anyPending = requests.some(r => r.status === 'pending')

  // setTimeout loop: re-scheduled after every fetch (fetchTick) and whenever
  // the pending state changes; cleared on unmount.
  useEffect(() => {
    if (!loaded) return
    const id = window.setTimeout(() => { void loadRequests() }, anyPending ? POLL_PENDING_MS : POLL_IDLE_MS)
    return () => window.clearTimeout(id)
  }, [loaded, anyPending, fetchTick, loadRequests])

  async function send(def: ActionDef) {
    if (pending) return
    if (def.action === 'unlink' && !window.confirm(t(UNLINK_CONFIRM))) return

    setPending(def.action)
    setResult(null)
    try {
      const res = await fetch('/api/nori', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: def.action }),
      })
      const data: { ok?: boolean; message?: string; error?: string; request?: NoriRequestRow } =
        await res.json().catch(() => ({}))
      const created = data.request
      if (created && typeof created.id === 'string') {
        // Optimistic insert; the refetch below is the source of truth.
        setRequests(prev => [created, ...prev.filter(r => r.id !== created.id)].slice(0, 20))
      }
      if (!res.ok || !data.ok) {
        setResult({ kind: 'error', message: data.error || t(FALLBACK_ERROR) })
      } else {
        setResult({ kind: 'success', message: t(data.message || SUCCESS_MESSAGE) })
      }
    } catch (err) {
      setResult({ kind: 'error', message: err instanceof Error ? err.message : t(FALLBACK_ERROR) })
    } finally {
      setPending(null)
      void loadRequests()
    }
  }

  return (
    <div className="space-y-4 max-w-2xl">
      <div className="flex flex-wrap gap-2">
        {ACTIONS.map(def => {
          const Icon = def.icon
          const isPending = pending === def.action
          return (
            <button
              key={def.action}
              type="button"
              onClick={() => send(def)}
              disabled={pending !== null}
              className={clsx(
                'inline-flex items-center gap-1.5 h-9 px-4 rounded-md text-white text-sm font-medium disabled:opacity-50',
                def.destructive ? 'bg-red-600 hover:bg-red-700' : 'bg-amazon-blue hover:bg-blue-700',
              )}
            >
              {isPending ? <Loader2 size={14} className="animate-spin" /> : <Icon size={14} />}
              {isPending ? 'Sending…' : def.label}
            </button>
          )
        })}
      </div>

      {result && (
        <div
          role={result.kind === 'error' ? 'alert' : 'status'}
          className={clsx(
            'flex items-start gap-2 rounded-md border px-3 py-2 text-sm',
            result.kind === 'success'
              ? 'border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-900/30 dark:text-green-300'
              : 'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300',
          )}
        >
          {result.kind === 'success'
            ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
            : <AlertCircle size={16} className="mt-0.5 shrink-0" />}
          <span>{result.message}</span>
        </div>
      )}

      <section className="pt-2">
        <h2 className="text-sm font-semibold text-gray-700 dark:text-gray-200 mb-2">Recent requests</h2>

        {loadError && (
          <p className="text-xs text-red-600 dark:text-red-400 mb-2">{t(LOAD_ERROR)}</p>
        )}

        {!loaded ? (
          <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
            <Loader2 size={14} className="animate-spin" />
          </div>
        ) : requests.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">No requests yet</p>
        ) : (
          <ul className="divide-y divide-gray-200 dark:divide-gray-700 rounded-md border border-gray-200 dark:border-gray-700">
            {requests.map(r => {
              const status = STATUS_STYLES[r.status] ?? {
                label: r.status,
                className: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
              }
              const label = ACTION_LABELS[r.action]
              return (
                <li key={r.id} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                        {label ? t(label) : r.action}
                        {r.orderId && <span data-no-translate className="font-mono"> · {r.orderId}</span>}
                      </span>
                      <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
                        {new Date(r.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <span className={clsx('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', status.className)}>
                      {t(status.label)}
                    </span>
                  </div>
                  {r.result && (
                    <p
                      data-no-translate
                      className="mt-1 whitespace-pre-wrap break-words text-xs text-gray-600 dark:text-gray-300"
                    >
                      {r.result}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
