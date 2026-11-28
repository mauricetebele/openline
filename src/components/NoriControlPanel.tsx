'use client'
import { useState } from 'react'
import { Link2, Unlink, Activity, RefreshCcw, Loader2, CheckCircle2, AlertCircle } from 'lucide-react'
import { clsx } from 'clsx'
import { useLanguage } from '@/context/LanguageContext'

type NoriAction = 'link' | 'unlink' | 'status' | 'shipstation_refresh'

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
  { action: 'shipstation_refresh', label: 'ShipStation Refresh', icon: RefreshCcw },
]

const SUCCESS_MESSAGE = 'Request sent to Nori, results will show up in your Grok Bot chat'
const FALLBACK_ERROR = 'Failed to send request to Nori'
const UNLINK_CONFIRM =
  'Are you sure you want to unlink the UPS account in Seller Central? This will disconnect UPS from your Amazon Seller Central account.'

type Result = { kind: 'success' | 'error'; message: string }

export default function NoriControlPanel() {
  const { t } = useLanguage()
  const [pending, setPending] = useState<NoriAction | null>(null)
  const [result, setResult] = useState<Result | null>(null)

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
      const data: { ok?: boolean; message?: string; error?: string } = await res.json().catch(() => ({}))
      if (!res.ok || !data.ok) {
        setResult({ kind: 'error', message: data.error || FALLBACK_ERROR })
      } else {
        setResult({ kind: 'success', message: data.message || SUCCESS_MESSAGE })
      }
    } catch (err) {
      setResult({ kind: 'error', message: err instanceof Error ? err.message : FALLBACK_ERROR })
    } finally {
      setPending(null)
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
    </div>
  )
}
