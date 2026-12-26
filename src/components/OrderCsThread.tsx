'use client'
/**
 * Collapsible "Customer Service" panel for the order view — shows the Maximus /
 * CS Beta back-and-forth (buyer ⇄ us) for the order, matched by Amazon Order ID.
 * Collapsed by default; the thread is lazy-fetched the first time it's expanded.
 */
import { useState } from 'react'
import { MessageSquare, ChevronDown, ChevronRight, Paperclip, Loader2, ExternalLink } from 'lucide-react'
import { clsx } from 'clsx'

interface CsMessage {
  id: string
  direction: 'INBOUND' | 'OUTBOUND'
  sender: string
  bodyText: string
  receivedAt: string
  kind: string | null
  attachments: { filename: string; url: string }[]
}
interface CsThread {
  id: string
  buyerAlias: string
  buyerName: string | null
  subject: string | null
  status: string
  summary: string | null
  messages: CsMessage[]
}

const fmt = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export default function OrderCsThread({ orderId, amazonOrderId }: { orderId: string; amazonOrderId: string | null }) {
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [threads, setThreads] = useState<CsThread[]>([])

  async function toggle() {
    const next = !open
    setOpen(next)
    if (next && !loaded && !loading) {
      setLoading(true)
      try {
        const r = await fetch(`/api/orders/${orderId}/cs-thread`, { cache: 'no-store' })
        if (r.ok) {
          const d = await r.json() as { threads: CsThread[] }
          setThreads(d.threads ?? [])
        }
      } catch { /* */ }
      finally { setLoading(false); setLoaded(true) }
    }
  }

  const totalMsgs = threads.reduce((s, t) => s + t.messages.length, 0)

  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
      <button
        onClick={toggle}
        className="w-full flex items-center gap-2 px-3 py-2.5 bg-gray-50 dark:bg-gray-800/50 hover:bg-gray-100 dark:hover:bg-gray-800 text-left">
        {open ? <ChevronDown size={16} className="text-gray-400 shrink-0" /> : <ChevronRight size={16} className="text-gray-400 shrink-0" />}
        <MessageSquare size={15} className="text-indigo-500 shrink-0" />
        <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">Customer Service</span>
        {loaded && (
          <span className="text-[11px] text-gray-400">{totalMsgs > 0 ? `${totalMsgs} message${totalMsgs === 1 ? '' : 's'}` : 'none'}</span>
        )}
      </button>

      {open && (
        <div className="p-3 bg-white dark:bg-gray-900 border-t border-gray-100 dark:border-gray-800">
          {loading ? (
            <div className="flex justify-center py-6"><Loader2 size={16} className="animate-spin text-gray-400" /></div>
          ) : !amazonOrderId ? (
            <p className="text-xs text-gray-400 py-2">No Amazon order number on this order to match a conversation.</p>
          ) : threads.length === 0 ? (
            <p className="text-xs text-gray-400 py-2">No customer-service messages for this order.</p>
          ) : (
            <div className="space-y-4">
              {threads.map(t => (
                <div key={t.id}>
                  {(t.subject || t.buyerName || t.buyerAlias) && (
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-gray-700 dark:text-gray-200 truncate">{t.subject || 'Conversation'}</div>
                        <div className="text-[11px] text-gray-400 truncate">{t.buyerName || t.buyerAlias}</div>
                      </div>
                      <a href="/cs-beta" target="_blank" rel="noopener noreferrer" className="shrink-0 inline-flex items-center gap-1 text-[11px] text-amazon-blue hover:underline">
                        <ExternalLink size={11} /> Maximus
                      </a>
                    </div>
                  )}
                  <div className="space-y-2">
                    {t.messages.map(m => {
                      const mine = m.direction === 'OUTBOUND'
                      return (
                        <div key={m.id} className={clsx('flex', mine ? 'justify-end' : 'justify-start')}>
                          <div className={clsx('max-w-[85%] rounded-2xl px-3 py-1.5 text-sm', mine ? 'bg-amazon-blue text-white rounded-br-sm' : 'bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-100 rounded-bl-sm')}>
                            <div className={clsx('text-[10px] font-semibold mb-0.5', mine ? 'text-white/70' : 'text-gray-500 dark:text-gray-400')}>
                              {mine ? 'Us' : (m.sender || 'Buyer')}
                            </div>
                            <div className="whitespace-pre-wrap break-words">{m.bodyText}</div>
                            {m.attachments.map((a, i) => (
                              <a key={i} href={a.url} target="_blank" rel="noopener noreferrer" className={clsx('mt-1 flex items-center gap-1.5 text-xs underline', mine ? 'text-white/90' : 'text-amazon-blue')}>
                                <Paperclip size={12} /> {a.filename}
                              </a>
                            ))}
                            <div className={clsx('text-[9px] mt-0.5', mine ? 'text-white/60' : 'text-gray-400')}>{fmt(m.receivedAt)}</div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
