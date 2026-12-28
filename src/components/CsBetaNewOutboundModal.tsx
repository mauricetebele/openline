'use client'

import { useEffect, useState } from 'react'
import { X, Search, Loader2, Send, Mail, User as UserIcon, CheckCircle2 } from 'lucide-react'

interface Contact { amazonOrderId: string; email: string; buyerName: string | null; threadId: string | null; source: 'thread' | 'shipstation' }

/**
 * Start a new outbound buyer message by order number. Looks up the buyer's
 * masked Amazon relay address (existing thread → ShipStation), then sends via the
 * Maximus mailbox. Pass `initialOrderId` to pre-fill + auto-look-up (e.g. the
 * "Message Buyer" button on an order view). `onSent` is optional — when omitted,
 * the modal shows a success confirmation instead of handing off to a caller.
 */
export default function CsBetaNewOutboundModal({ onClose, onSent, initialOrderId }: { onClose: () => void; onSent?: (threadId: string) => void; initialOrderId?: string }) {
  const [orderId, setOrderId] = useState(initialOrderId ?? '')
  const [looking, setLooking] = useState(false)
  const [contact, setContact] = useState<Contact | null>(null)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function lookup() {
    const id = orderId.trim()
    if (!id || looking) return
    setLooking(true); setError(null); setContact(null)
    try {
      const r = await fetch(`/api/cs-beta/outbound?orderId=${encodeURIComponent(id)}`, { cache: 'no-store' })
      const d = await r.json()
      if (!r.ok) { setError(d.error || 'Could not find the buyer for this order.'); return }
      setContact(d as Contact)
      setSubject(`Regarding your order ${d.amazonOrderId}`)
    } catch { setError('Lookup failed. Try again.') }
    finally { setLooking(false) }
  }

  // Pre-filled (from an order view) → look up the buyer automatically.
  useEffect(() => {
    if (initialOrderId) lookup()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function send() {
    if (!contact || !body.trim() || sending) return
    setSending(true); setError(null)
    try {
      const r = await fetch('/api/cs-beta/outbound', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: orderId.trim(), subject: subject.trim() || undefined, body: body.trim() }),
      })
      const d = await r.json()
      if (!r.ok) { setError(d.error || 'Could not send the message.'); return }
      if (onSent) onSent(d.threadId)
      else setSentTo(d.email || contact.email)
    } catch { setError('Send failed. Try again.') }
    finally { setSending(false) }
  }

  return (
    <div className="fixed inset-0 z-[1000] bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-gray-900 shadow-2xl border border-gray-200 dark:border-gray-700 overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-100 dark:border-gray-800">
          <Mail size={16} className="text-indigo-500" />
          <h2 className="text-sm font-bold text-gray-900 dark:text-gray-100">Message a buyer</h2>
          <button onClick={onClose} className="ml-auto p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400"><X size={16} /></button>
        </div>

        <div className="p-4 space-y-3">
          {sentTo ? (
            <div className="flex flex-col items-center text-center py-5 gap-2">
              <CheckCircle2 size={36} className="text-emerald-500" />
              <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">Message sent to the buyer</div>
              <div className="text-xs text-gray-500 break-all">to <span className="font-mono">{sentTo}</span></div>
            </div>
          ) : (<>
          <div>
            <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">Order number</label>
            <div className="flex gap-2">
              <input
                value={orderId}
                onChange={e => { setOrderId(e.target.value); setContact(null) }}
                onKeyDown={e => { if (e.key === 'Enter') lookup() }}
                placeholder="OLM-47725 or 112-5770650-4189014"
                className="flex-1 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 outline-none focus:ring-1 focus:ring-amazon-blue" />
              <button onClick={lookup} disabled={!orderId.trim() || looking}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gray-100 dark:bg-gray-800 border border-gray-300 dark:border-gray-700 px-3 text-sm font-medium text-gray-700 dark:text-gray-200 disabled:opacity-50">
                {looking ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />} Look up
              </button>
            </div>
          </div>

          {contact && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-900/20 px-3 py-2 text-xs space-y-1">
              <div className="flex items-center gap-1.5 text-gray-700 dark:text-gray-200"><UserIcon size={12} /> <span className="font-semibold">{contact.buyerName || 'Buyer'}</span></div>
              <div className="flex items-center gap-1.5 text-gray-500 dark:text-gray-400"><Mail size={12} /> <span className="font-mono break-all">{contact.email}</span></div>
              <div className="text-[11px] text-gray-400">{contact.source === 'thread' ? 'From an existing conversation' : 'From ShipStation order record'}{contact.threadId ? ' · continues the existing thread' : ''}</div>
            </div>
          )}

          {contact && (
            <>
              <div>
                <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">Subject</label>
                <input value={subject} onChange={e => setSubject(e.target.value)}
                  className="w-full text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 outline-none focus:ring-1 focus:ring-amazon-blue" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">Message</label>
                <textarea value={body} onChange={e => setBody(e.target.value)} rows={6}
                  placeholder="Write your message to the buyer…"
                  className="w-full text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 outline-none focus:ring-1 focus:ring-amazon-blue resize-none" />
              </div>
            </>
          )}

          {error && <p className="text-xs text-red-600">{error}</p>}
          </>)}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-gray-100 dark:border-gray-800">
          {sentTo ? (
            <button onClick={onClose} className="text-sm font-semibold px-4 py-1.5 rounded-lg bg-amazon-blue text-white">Done</button>
          ) : (<>
            <button onClick={onClose} className="text-sm px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-700 text-gray-600 dark:text-gray-300">Cancel</button>
            <button onClick={send} disabled={!contact || !body.trim() || sending}
              className="inline-flex items-center gap-1.5 text-sm font-semibold px-4 py-1.5 rounded-lg bg-amazon-blue text-white disabled:opacity-40">
              {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Send message
            </button>
          </>)}
        </div>
      </div>
    </div>
  )
}
