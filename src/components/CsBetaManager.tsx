'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { clsx } from 'clsx'
import {
  AlertCircle, CheckCircle2, Inbox, Loader2, MessageSquare, Package, Paperclip,
  RefreshCcw, Shield, Sparkles, X, XCircle, FileText, ExternalLink,
} from 'lucide-react'
import OrderDetailView from './OrderDetailView'

type Status = 'NEEDS_REVIEW' | 'APPROVED' | 'SENT' | 'REJECTED' | 'SEND_FAILED'
type Decision = 'APPROVE_AS_IS' | 'EDIT_AND_APPROVE' | 'REJECT'

interface Attachment { url: string | null; filename: string; contentType: string; size: number }
interface ThreadRow {
  id: string; amazonOrderId: string | null; buyerAlias: string; buyerName: string | null
  subject: string | null; status: Status; summary: string | null; confidence: number | null
  isSample: boolean; lastMessageAt: string; messageCount: number
}
interface Message {
  id: string; direction: 'INBOUND' | 'OUTBOUND'; sender: string; bodyText: string
  receivedAt: string; attachments: Attachment[]
}
interface Feedback {
  id: string; decision: Decision; editedResponse: string | null; reason: string
  reviewerName: string; reviewerEmail: string; createdAt: string
}
interface SendAttempt { id: string; status: string; error: string | null; sentAt: string }
interface MailboxStatus { address: string; connected: boolean; reason: string | null }
interface Guideline {
  id: string; body: string; status: 'PROPOSED' | 'APPROVED' | 'REJECTED'
  proposedBy: string; reviewedByName: string | null; reviewedAt: string | null
}
interface OrderContext {
  found: boolean
  reason: string | null
  message: string | null
  order: null | {
    id: string; amazonOrderId: string; olmNumber: number | null; purchaseDate: string
    orderStatus: string; workflowStatus: string; fulfillmentChannel: string | null
    orderTotal: number | null; currency: string | null; shipToName: string | null
    shipToCity: string | null; shipToState: string | null
    isBuyerRequestedCancel: boolean; buyerCancelReason: string | null
    isReplacement: boolean | null; replacedOrderId: string | null
    internalNotes: string | null
    packages: { carrier: string | null; trackingNumber: string | null }[]
    items: { sku: string | null; title: string | null; quantity: number; itemPrice: number | null; grade: string | null }[]
  }
  returns?: {
    mfn: { returnStatus: string | null; returnReason: string | null; buyerComment: string | null; resolution: string | null; trackingNumber: string | null }[]
    fba: { status: string | null; reason: string | null; customerComments: string | null; sku: string }[]
  }
  refunds?: {
    finances: { amount: number | null; postedDate: string; sku: string | null }[]
    fba: { refundAmount: number | null; refundDate: string; sku: string | null }[]
    issued: { amount: number | null; reason: string; feedStatus: string | null; createdAt: string }[]
  }
  replacements?: { replacementOrderId: string; originalOrderId: string; title: string; shippedAt: string | null }[]
}

const STATUS_LABEL: Record<Status, string> = {
  NEEDS_REVIEW: 'Needs review',
  APPROVED: 'Approved',
  SENT: 'Sent',
  REJECTED: 'Rejected',
  SEND_FAILED: 'Send failed',
}
const STATUS_CLASS: Record<Status, string> = {
  NEEDS_REVIEW: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-blue-100 text-blue-800',
  SENT: 'bg-green-100 text-green-800',
  REJECTED: 'bg-red-100 text-red-800',
  SEND_FAILED: 'bg-orange-100 text-orange-800',
}

const fmtDT = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const fmtD = (iso: string) => new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
const money = (n: number | null, c: string | null) => n == null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: c ?? 'USD' })
const fmtSize = (n: number) => n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`
const OUTBOUND_ACCEPT = '.pdf,.png,.jpg,.jpeg,.gif,.txt,.docx,application/pdf,image/png,image/jpeg,image/gif,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const OUTBOUND_MAX_TOTAL = 10 * 1024 * 1024

function uploadCsBetaFiles(
  threadId: string,
  files: File[],
  onProgress: (pct: number) => void,
): Promise<{ attachments: Attachment[] }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/cs-beta/${threadId}/attachments`)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100))
    }
    xhr.onload = () => {
      try {
        const d = JSON.parse(xhr.responseText || '{}')
        if (xhr.status >= 200 && xhr.status < 300) resolve({ attachments: d.attachments ?? [] })
        else reject(new Error(d.error || 'Upload failed'))
      } catch {
        reject(new Error('Upload failed'))
      }
    }
    xhr.onerror = () => reject(new Error('Upload failed'))
    const fd = new FormData()
    files.forEach(f => fd.append('file', f))
    xhr.send(fd)
  })
}

export default function CsBetaManager() {
  const [filter, setFilter] = useState<'ALL' | Status>('ALL')
  const [threads, setThreads] = useState<ThreadRow[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [stats, setStats] = useState({ reviewed: 0, approvalAsIsRate: null as number | null, averageConfidence: null as number | null })
  const [mailbox, setMailbox] = useState<MailboxStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [guidelines, setGuidelines] = useState<Guideline[]>([])
  const [sampleBusy, setSampleBusy] = useState(false)
  const [ingestBusy, setIngestBusy] = useState(false)
  const [ingestNotice, setIngestNotice] = useState<string | null>(null)
  const [ingestError, setIngestError] = useState<string | null>(null)
  const [tab, setTab] = useState<'threads' | 'guidelines'>('threads')
  const ingestTimers = useRef<number[]>([])

  const loadList = useCallback((opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true)
    const q = filter === 'ALL' ? '' : `?status=${filter}`
    fetch(`/api/cs-beta${q}`).then(r => r.json()).then(d => {
      setThreads(d.threads ?? [])
      setCounts(d.counts ?? {})
      setStats(d.stats ?? { reviewed: 0, approvalAsIsRate: null, averageConfidence: null })
      setMailbox(d.mailbox ?? null)
    }).catch(() => {}).finally(() => { if (!opts?.silent) setLoading(false) })
  }, [filter])
  const loadListRef = useRef(loadList)
  loadListRef.current = loadList

  const loadGuidelines = useCallback(() => {
    fetch('/api/cs-beta/guidelines').then(r => r.json()).then(d => setGuidelines(d.guidelines ?? [])).catch(() => {})
  }, [])

  useEffect(() => { loadList() }, [loadList])
  useEffect(() => { loadGuidelines() }, [loadGuidelines])
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('thread')
    if (id) setSelectedId(id)
  }, [])
  useEffect(() => () => {
    ingestTimers.current.forEach(id => window.clearTimeout(id))
    ingestTimers.current = []
  }, [])

  async function loadSample() {
    setSampleBusy(true)
    try {
      await fetch('/api/cs-beta/sample', { method: 'POST' })
      loadList(); loadGuidelines()
    } finally { setSampleBusy(false) }
  }
  async function clearSample() {
    setSampleBusy(true)
    try {
      await fetch('/api/cs-beta/sample', { method: 'DELETE' })
      setSelectedId(null); loadList(); loadGuidelines()
    } finally { setSampleBusy(false) }
  }

  async function ingestNow() {
    if (ingestBusy) return
    setIngestBusy(true)
    setIngestError(null)
    setIngestNotice(null)
    try {
      const res = await fetch('/api/cs-beta/ingest-now', { method: 'POST' })
      const d = await res.json().catch(() => ({})) as { ok?: boolean; error?: string }
      if (!res.ok || !d.ok) {
        setIngestError(d.error || 'Could not trigger message ingest.')
        return
      }
      setIngestNotice('Ingestion triggered. New messages and drafts will appear shortly.')
      loadListRef.current({ silent: true })
      ingestTimers.current.forEach(id => window.clearTimeout(id))
      ingestTimers.current = [3000, 8000, 15000].map(ms =>
        window.setTimeout(() => loadListRef.current({ silent: true }), ms),
      )
    } catch {
      setIngestError('Could not trigger message ingest.')
    } finally {
      setIngestBusy(false)
    }
  }

  return (
    <div className="p-4 space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <Sparkles size={18} className="text-amazon-blue" /> Customer Service BETA
          </h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Maximus drafts Amazon buyer replies. Admins review them here. Approving a real thread sends the reply from the Maximus mailbox.
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className={clsx('text-[11px] px-2 py-1 rounded font-medium', mailbox?.connected ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800')} title={mailbox?.reason ?? undefined}>
            {mailbox?.connected ? `Sends from ${mailbox.address}` : 'Mailbox not connected'}
          </span>
          <button
            onClick={ingestNow}
            disabled={ingestBusy}
            className="h-8 px-2.5 rounded-md bg-amazon-blue text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            {ingestBusy ? <Loader2 size={13} className="animate-spin" /> : <Inbox size={13} />}
            {ingestBusy ? 'Ingesting…' : 'Ingest Messages'}
          </button>
          <button onClick={loadSample} disabled={sampleBusy} className="h-8 px-2.5 rounded-md border border-gray-300 text-xs font-medium hover:bg-gray-50">
            {sampleBusy ? <Loader2 size={13} className="animate-spin inline" /> : 'Load SAMPLE data'}
          </button>
          <button onClick={clearSample} disabled={sampleBusy} className="h-8 px-2.5 rounded-md border border-gray-300 text-xs font-medium hover:bg-gray-50">
            Clear SAMPLE data
          </button>
        </div>
      </div>

      {ingestNotice && (
        <div className="flex items-start gap-2 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800">
          <CheckCircle2 size={14} className="mt-0.5 shrink-0" />
          <span>{ingestNotice}</span>
        </div>
      )}
      {ingestError && (
        <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          <span>{ingestError}</span>
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <Stat label="Threads" value={String(counts.ALL ?? 0)} />
        <Stat label="Reviewed" value={String(stats.reviewed)} />
        <Stat label="Approved as-is" value={stats.approvalAsIsRate == null ? '—' : `${stats.approvalAsIsRate}%`} />
        <Stat label="Avg confidence" value={stats.averageConfidence == null ? '—' : `${stats.averageConfidence}%`} />
      </div>

      <div className="flex gap-2 text-xs">
        <button onClick={() => setTab('threads')} className={clsx('px-2.5 py-1 rounded font-medium', tab === 'threads' ? 'bg-amazon-blue text-white' : 'text-gray-500')}>Threads</button>
        <button onClick={() => setTab('guidelines')} className={clsx('px-2.5 py-1 rounded font-medium', tab === 'guidelines' ? 'bg-amazon-blue text-white' : 'text-gray-500')}>Guidelines</button>
      </div>

      {tab === 'guidelines' ? (
        <GuidelinesPanel guidelines={guidelines} onChanged={loadGuidelines} />
      ) : (
        <div className="flex h-[calc(100vh-16rem)] gap-4">
          <div className="w-96 shrink-0 flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
            <div className="flex flex-wrap gap-1 p-2 border-b border-gray-100 dark:border-gray-800">
              {(['ALL', 'NEEDS_REVIEW', 'APPROVED', 'SENT', 'REJECTED', 'SEND_FAILED'] as const).map(s => (
                <button key={s} onClick={() => { setFilter(s); setSelectedId(null) }}
                  className={clsx('px-2 py-0.5 rounded text-[11px] font-medium', filter === s ? 'bg-amazon-blue text-white' : 'text-gray-500 hover:text-gray-700')}>
                  {s === 'ALL' ? 'All' : STATUS_LABEL[s]} <span className="opacity-70">{counts[s] ?? 0}</span>
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800">
              {loading ? <div className="p-6 text-center text-gray-400"><Loader2 className="animate-spin inline" size={16} /></div>
                : threads.length === 0 ? <div className="p-6 text-center text-sm text-gray-400">No buyer threads yet. Maximus will post incoming messages here.</div>
                : threads.map(t => (
                  <button key={t.id} onClick={() => setSelectedId(t.id)}
                    className={clsx('w-full text-left px-3 py-2.5', selectedId === t.id ? 'bg-indigo-50 dark:bg-indigo-900/20' : 'hover:bg-gray-50 dark:hover:bg-gray-800/60')}>
                    <div className="flex items-center gap-2">
                      {t.isSample && <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 font-semibold">SAMPLE</span>}
                      <span className="text-xs font-mono text-gray-700 dark:text-gray-300 truncate">{t.amazonOrderId ?? 'No order #'}</span>
                      <span className={clsx('ml-auto text-[10px] px-1.5 py-0.5 rounded font-semibold', STATUS_CLASS[t.status])}>{STATUS_LABEL[t.status]}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-gray-500 truncate">{t.buyerName || t.buyerAlias} · {t.messageCount} msg{t.messageCount === 1 ? '' : 's'}</div>
                    <div className="text-[11px] text-gray-400 truncate">{t.summary || t.subject || 'Waiting for Maximus summary'}</div>
                  </button>
                ))}
            </div>
          </div>

          <div className="flex-1 min-w-0 border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
            {selectedId
              ? <ThreadDetail key={selectedId} id={selectedId} onChanged={loadList} />
              : <div className="h-full flex items-center justify-center text-sm text-gray-400">Select a thread to review the buyer conversation.</div>}
          </div>
        </div>
      )}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2 bg-white dark:bg-gray-900">
      <div className="text-[10px] uppercase tracking-wide text-gray-400">{label}</div>
      <div className="text-lg font-semibold text-gray-900 dark:text-white">{value}</div>
    </div>
  )
}

function ThreadDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [data, setData] = useState<{ thread: {
    id: string; amazonOrderId: string | null; buyerAlias: string; buyerName: string | null
    replyToAddress: string; subject: string | null; status: Status; summary: string | null
    proposedResponse: string | null; confidence: number | null; confidenceReason: string | null
    approvedResponse: string | null; isSample: boolean; messages: Message[]; feedback: Feedback[]
    sendAttempts: SendAttempt[]; outboundAttachments: Attachment[]
  }; orderContext: OrderContext; mailbox: MailboxStatus } | null>(null)
  const [loading, setLoading] = useState(true)
  const [decision, setDecision] = useState<Decision>('APPROVE_AS_IS')
  const [reason, setReason] = useState('')
  const [edited, setEdited] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [queued, setQueued] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadPct, setUploadPct] = useState(0)
  const [uploadError, setUploadError] = useState<string | null>(null)
  // Internal order opened in an overlay modal (blue Order ID in the sidebar).
  const [orderModalId, setOrderModalId] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(() => {
    setLoading(true)
    fetch(`/api/cs-beta/${id}`).then(r => r.json()).then(d => {
      if (!d.error) {
        setData(d)
        setEdited(d.thread.proposedResponse ?? '')
        setQueued(d.thread.outboundAttachments ?? [])
      }
    }).catch(() => {}).finally(() => setLoading(false))
  }, [id])
  useEffect(() => { load() }, [load])

  async function onPickFiles(list: FileList | null) {
    const files = Array.from(list ?? [])
    if (!files.length) return
    const nextTotal = queued.reduce((s, a) => s + a.size, 0) + files.reduce((s, f) => s + f.size, 0)
    if (nextTotal > OUTBOUND_MAX_TOTAL) {
      setUploadError('Attachments exceed the 10 MB total limit for Gmail and Amazon buyer messages.')
      if (fileRef.current) fileRef.current.value = ''
      return
    }
    setUploading(true); setUploadPct(0); setUploadError(null)
    try {
      const d = await uploadCsBetaFiles(id, files, setUploadPct)
      setQueued(d.attachments)
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : 'Upload failed')
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  async function removeQueued(att: Attachment) {
    setUploadError(null)
    const res = await fetch(`/api/cs-beta/${id}/attachments`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: att.url, filename: att.filename }),
    })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) { setUploadError(d.error || 'Could not remove attachment'); return }
    setQueued(d.attachments ?? [])
  }

  async function submit() {
    if (!reason.trim()) { setError('Please say why.'); return }
    if (uploading) { setError('Wait for attachments to finish uploading.'); return }
    setSaving(true); setError(null)
    try {
      const res = await fetch(`/api/cs-beta/${id}/feedback`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, reason: reason.trim(), editedResponse: decision === 'EDIT_AND_APPROVE' ? edited : undefined }),
      })
      const d = await res.json()
      if (!res.ok) { setError(d.error || 'Could not save feedback'); return }
      if (d.sent === false && d.error) setError(d.error)
      else setReason('')
      load(); onChanged()
    } finally { setSaving(false) }
  }

  if (loading || !data) return <div className="h-full flex items-center justify-center text-gray-400"><Loader2 className="animate-spin" size={18} /></div>
  const t = data.thread
  const o = data.orderContext

  return (
    <div className="h-full flex flex-col">
      <div className="px-4 py-2.5 border-b border-gray-100 dark:border-gray-800 flex items-center gap-2">
        {t.isSample && <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 font-semibold">SAMPLE</span>}
        {t.amazonOrderId ? (
          <a
            href={`https://sellercentral.amazon.com/orders-v3/order/${t.amazonOrderId}`}
            target="_blank" rel="noopener noreferrer"
            title="Open this order on Amazon Seller Central"
            className="group inline-flex items-center gap-1 text-sm font-bold font-mono text-gray-900 dark:text-white hover:text-amazon-orange"
          >
            {t.amazonOrderId}
            <ExternalLink size={12} className="opacity-0 group-hover:opacity-100 text-gray-400" />
          </a>
        ) : (
          <span className="text-sm font-bold font-mono text-gray-900 dark:text-white">No order number</span>
        )}
        <span className={clsx('text-[10px] px-1.5 py-0.5 rounded font-semibold', STATUS_CLASS[t.status])}>{STATUS_LABEL[t.status]}</span>
        <span className="text-xs text-gray-500 truncate">{t.buyerName || t.buyerAlias}</span>
      </div>

      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 overflow-y-auto p-4 space-y-4">
          {t.isSample && (
            <div className="text-xs rounded-md bg-purple-50 text-purple-800 px-3 py-2">
              SAMPLE data for UI review. This is not a real buyer conversation and will never be emailed.
            </div>
          )}

          <section className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900/40 overflow-hidden">
            <h2 className="flex items-center gap-2 px-3.5 py-2.5 border-b border-gray-100 dark:border-gray-800 text-sm font-bold text-gray-800 dark:text-gray-100">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-indigo-100 text-indigo-600 dark:bg-indigo-900/40 dark:text-indigo-300"><MessageSquare size={14} /></span>
              Buyer Thread
            </h2>
            <div className="space-y-2 p-3.5">
              {t.messages.map(m => (
                <div key={m.id} className={clsx('flex', m.direction === 'OUTBOUND' ? 'justify-end' : 'justify-start')}>
                  <div className={clsx('max-w-[85%] rounded-lg px-3 py-2', m.direction === 'OUTBOUND' ? 'bg-indigo-50 dark:bg-indigo-900/30' : 'bg-gray-100 dark:bg-gray-800')}>
                    <div className="flex items-center gap-2 text-[10px] text-gray-500 mb-0.5">
                      <span className="font-semibold text-gray-700 dark:text-gray-300">{m.direction === 'OUTBOUND' ? 'Seller reply' : m.sender}</span>
                      <span>{fmtDT(m.receivedAt)}</span>
                    </div>
                    <p className="text-xs text-gray-800 dark:text-gray-200 whitespace-pre-wrap">{m.bodyText}</p>
                    <Thumbs attachments={m.attachments} />
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900/40 overflow-hidden">
            <h2 className="flex items-center gap-2 px-3.5 py-2.5 border-b border-gray-100 dark:border-gray-800 text-sm font-bold text-gray-800 dark:text-gray-100">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><FileText size={14} /></span>
              Inquiry Summary
            </h2>
            <p className="px-3.5 py-3 text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap">{t.summary || 'Maximus has not posted a summary yet.'}</p>
          </section>

          <section className="rounded-xl border border-violet-200 dark:border-violet-800/60 bg-white dark:bg-gray-900/40 overflow-hidden ring-1 ring-violet-100 dark:ring-violet-900/30">
            <h2 className="flex items-center gap-2 px-3.5 py-2.5 border-b border-violet-100 dark:border-violet-900/40 text-sm font-bold text-gray-800 dark:text-gray-100 bg-violet-50/60 dark:bg-violet-900/10">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-violet-100 text-violet-600 dark:bg-violet-900/40 dark:text-violet-300"><Sparkles size={14} /></span>
              Maximus&rsquo; Proposed Response
              {t.confidence != null && (
                <span className={clsx('ml-auto text-[10px] px-1.5 py-0.5 rounded-full font-semibold', t.confidence >= 80 ? 'bg-green-100 text-green-800' : t.confidence >= 60 ? 'bg-amber-100 text-amber-800' : 'bg-red-100 text-red-800')}>
                  {t.confidence}% confidence
                </span>
              )}
            </h2>
            <div className="px-3.5 py-3">
              {t.confidenceReason && <p className="text-[11px] text-gray-500 mb-2">{t.confidenceReason}</p>}
              <p className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap">{t.proposedResponse || 'No proposed response yet.'}</p>
              {t.approvedResponse && t.approvedResponse !== t.proposedResponse && (
                <div className="mt-2 text-xs text-gray-600"><span className="font-semibold">Approved text:</span> {t.approvedResponse}</div>
              )}
            </div>
          </section>

          <section className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-white dark:bg-gray-900/40 ring-1 ring-amber-100 dark:ring-amber-900/30 p-3.5 space-y-2.5">
            <h2 className="flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-100">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-300"><Shield size={14} /></span>
              Administrator Feedback
            </h2>
            <div className="flex flex-wrap gap-2 text-xs">
              {([
                ['APPROVE_AS_IS', 'Good as-is', CheckCircle2],
                ['EDIT_AND_APPROVE', 'Edit and approve', RefreshCcw],
                ['REJECT', 'Reject', XCircle],
              ] as const).map(([value, label, Icon]) => (
                <button key={value} onClick={() => setDecision(value)}
                  className={clsx('inline-flex items-center gap-1 px-2.5 py-1 rounded-md border', decision === value ? 'border-amazon-blue bg-indigo-50 text-amazon-blue' : 'border-gray-300 text-gray-600')}>
                  <Icon size={12} /> {label}
                </button>
              ))}
            </div>
            {decision === 'EDIT_AND_APPROVE' && (
              <textarea value={edited} onChange={e => setEdited(e.target.value)} rows={5}
                className="w-full rounded-md border border-gray-300 dark:border-gray-600 dark:bg-gray-800 px-2.5 py-1.5 text-xs" />
            )}
            {t.status !== 'SENT' && decision !== 'REJECT' && (
              <div className="rounded-md border border-dashed border-gray-300 dark:border-gray-600 px-2.5 py-2 space-y-2">
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading || saving}
                    className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-gray-300 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                    {uploading ? <Loader2 size={13} className="animate-spin" /> : <Paperclip size={13} />}
                    Attach files
                  </button>
                  <span className="text-[11px] text-gray-400">PDF, PNG, JPG, GIF, TXT, DOCX · 10 MB total</span>
                </div>
                <input ref={fileRef} type="file" multiple hidden accept={OUTBOUND_ACCEPT} onChange={e => onPickFiles(e.target.files)} />
                {uploading && (
                  <div className="space-y-1">
                    <div className="h-1.5 rounded bg-gray-100 overflow-hidden">
                      <div className="h-full bg-amazon-blue transition-all" style={{ width: `${uploadPct}%` }} />
                    </div>
                    <p className="text-[11px] text-gray-500">Uploading… {uploadPct}%</p>
                  </div>
                )}
                {queued.length > 0 && (
                  <ul className="space-y-1">
                    {queued.map((a, i) => (
                      <li key={`${a.url ?? a.filename}-${i}`} className="flex items-center gap-2 text-[11px] text-gray-700 dark:text-gray-300">
                        <Paperclip size={11} className="text-gray-400 shrink-0" />
                        <span className="truncate">{a.filename}</span>
                        <span className="text-gray-400 shrink-0">{fmtSize(a.size)}</span>
                        <button type="button" onClick={() => removeQueued(a)} disabled={uploading || saving}
                          className="ml-auto text-gray-400 hover:text-red-500" title={`Remove ${a.filename}`}>
                          <X size={12} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {uploadError && <p className="text-xs text-red-600">{uploadError}</p>}
              </div>
            )}
            <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} placeholder="Why is this the right call?"
              className="w-full rounded-md border border-gray-300 dark:border-gray-600 dark:bg-gray-800 px-2.5 py-1.5 text-xs" />
            {error && <p className="text-xs text-red-600">{error}</p>}
            <button onClick={submit} disabled={saving || uploading} className="h-8 px-3 rounded-md bg-amazon-blue text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-50">
              {saving ? <Loader2 size={13} className="animate-spin inline" /> : 'Save feedback'}
            </button>
            <p className="text-[11px] text-gray-400">
              {t.isSample
                ? 'Approving a SAMPLE thread records feedback and does not email anyone.'
                : 'Approving sends the approved text to the buyer from the Maximus mailbox.'}
            </p>
            {(t.status === 'SEND_FAILED' || (t.status === 'APPROVED' && !t.isSample)) && (
              <div className={clsx(
                'rounded-md px-2.5 py-2 text-xs space-y-1',
                t.status === 'SEND_FAILED' ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-900',
              )}>
                <div className="font-semibold">{t.status === 'SEND_FAILED' ? 'Send failed' : 'Approved reply not sent yet'}</div>
                <div>
                  {t.sendAttempts.find(a => a.status === 'FAILED' || a.status === 'BLOCKED')?.error
                    || data.mailbox.reason
                    || 'The approved reply was not sent.'}
                </div>
                {queued.length > 0 && (
                  <div className="text-[11px]">Queued attachments will be included on retry: {queued.map(a => a.filename).join(', ')}</div>
                )}
                {!t.isSample && (
                  <button onClick={async () => {
                    setSaving(true); setError(null)
                    try {
                      const res = await fetch(`/api/cs-beta/${id}/send`, { method: 'POST' })
                      const d = await res.json()
                      if (!res.ok) setError(d.error || 'Send failed')
                      load(); onChanged()
                    } finally { setSaving(false) }
                  }} className={clsx(
                    'h-7 px-2 rounded-md border text-xs font-medium',
                    t.status === 'SEND_FAILED' ? 'border-red-300' : 'border-blue-300',
                  )}>{t.status === 'SEND_FAILED' ? 'Retry send' : 'Send approved reply'}</button>
                )}
              </div>
            )}
            {t.status === 'SENT' && <p className="text-xs text-green-700">Approved reply sent to the buyer.</p>}
            {t.feedback.length > 0 && (
              <div className="pt-2 border-t border-gray-100 dark:border-gray-800 space-y-2">
                {t.feedback.map(f => (
                  <div key={f.id} className="text-xs">
                    <div className="font-medium text-gray-700 dark:text-gray-300">{f.decision.replaceAll('_', ' ')} · {f.reviewerName} · {fmtDT(f.createdAt)}</div>
                    <div className="text-gray-500">{f.reason}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="w-80 shrink-0 border-l border-gray-100 dark:border-gray-800 overflow-y-auto p-3 text-xs space-y-2 bg-gray-50/50 dark:bg-gray-900/40">
          <div className="flex items-center gap-1.5 font-semibold text-gray-700 dark:text-gray-300"><Package size={13} /> Order data</div>
          {!o.found ? (
            <div className="rounded-md bg-amber-50 text-amber-900 px-2 py-2 flex gap-1.5">
              <AlertCircle size={13} className="shrink-0 mt-0.5" />
              <span>{o.message}</span>
            </div>
          ) : o.order && (
            <>
              <button
                type="button"
                onClick={() => o.order && setOrderModalId(o.order.id)}
                title="Open the full order in a panel"
                className="font-mono text-amazon-blue hover:underline text-left"
              >
                {o.order.amazonOrderId}{o.order.olmNumber != null ? ` · OLM-${o.order.olmNumber}` : ''}
              </button>
              <KV k="Order date" v={fmtD(o.order.purchaseDate)} />
              <KV k="Amazon status" v={o.order.orderStatus} />
              <KV k="Workflow" v={o.order.workflowStatus} />
              <KV k="Customer" v={o.order.shipToName ?? '—'} />
              <KV k="Ship to" v={[o.order.shipToCity, o.order.shipToState].filter(Boolean).join(', ') || '—'} />
              <KV k="Total" v={money(o.order.orderTotal, o.order.currency)} />
              {o.order.isBuyerRequestedCancel && <KV k="Cancel request" v={o.order.buyerCancelReason || 'Yes'} />}
              {o.order.replacedOrderId && <KV k="Replaces" v={o.order.replacedOrderId} />}
              {o.order.packages.map((p, i) => (
                <KV key={i} k={i === 0 ? 'Tracking' : `Package ${i + 1}`} v={`${p.carrier ?? '—'} ${p.trackingNumber ?? ''}`.trim()} />
              ))}
              {o.order.internalNotes && (
                <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
                  <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Internal notes</div>
                  <p className="text-gray-700 dark:text-gray-300 whitespace-pre-wrap">{o.order.internalNotes}</p>
                </div>
              )}
              <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
                <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Items</div>
                {o.order.items.map((it, i) => (
                  <div key={i} className="mb-1">
                    <div className="text-gray-700 dark:text-gray-300 leading-tight">{it.title ?? it.sku ?? '—'}</div>
                    <div className="text-gray-400">{it.sku} · qty {it.quantity}{it.grade ? ` · ${it.grade}` : ''} · {money(it.itemPrice, o.order!.currency)}</div>
                  </div>
                ))}
              </div>
            </>
          )}

          {(o.returns?.mfn.length || o.returns?.fba.length) ? (
            <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
              <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Returns</div>
              {o.returns?.mfn.map((r, i) => (
                <div key={`m${i}`} className="mb-1 text-gray-700 dark:text-gray-300">
                  MFN {r.returnStatus ?? '—'} · {r.returnReason ?? '—'}{r.resolution ? ` · ${r.resolution}` : ''}
                  {r.buyerComment && <div className="text-gray-500">{r.buyerComment}</div>}
                </div>
              ))}
              {o.returns?.fba.map((r, i) => (
                <div key={`f${i}`} className="mb-1 text-gray-700 dark:text-gray-300">FBA {r.status ?? '—'} · {r.reason ?? r.sku}</div>
              ))}
            </div>
          ) : null}

          {(o.refunds && (o.refunds.finances.length + o.refunds.fba.length + o.refunds.issued.length) > 0) && (
            <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
              <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Refunds</div>
              {o.refunds.finances.map((r, i) => <div key={`rf${i}`}>Finance {money(r.amount, 'USD')} · {fmtD(r.postedDate)}</div>)}
              {o.refunds.fba.map((r, i) => <div key={`rfa${i}`}>FBA {money(r.refundAmount, 'USD')} · {fmtD(r.refundDate)}</div>)}
              {o.refunds.issued.map((r, i) => <div key={`ri${i}`}>Issued {money(r.amount, 'USD')} · {r.reason}</div>)}
            </div>
          )}

          {o.replacements && o.replacements.length > 0 && (
            <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
              <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Replacements</div>
              {o.replacements.map((r, i) => <div key={i}>{r.replacementOrderId} · {r.title}</div>)}
            </div>
          )}
        </aside>
      </div>

      {orderModalId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4" onClick={() => setOrderModalId(null)}>
          <div className="w-full max-w-5xl max-h-[92vh] flex flex-col bg-gray-50 dark:bg-gray-900 rounded-xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="shrink-0 flex items-center justify-between px-5 py-3 border-b border-gray-200 dark:border-white/10 bg-white dark:bg-gray-900">
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white font-mono">Order {o.order?.amazonOrderId}</h2>
              <button onClick={() => setOrderModalId(null)} className="text-gray-400 hover:text-gray-700 dark:hover:text-white" aria-label="Close"><X size={18} /></button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain">
              <OrderDetailView orderId={orderModalId} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function Thumbs({ attachments }: { attachments: Attachment[] }) {
  if (!attachments.length) return null
  return (
    <div className="flex flex-wrap gap-2 mt-1.5">
      {attachments.map((a, i) => (
        a.url ? (
          <a key={i} href={a.url} target="_blank" rel="noopener noreferrer" title={a.filename}
            className="block border border-gray-200 rounded-md overflow-hidden hover:border-indigo-400">
            {a.contentType.startsWith('image/')
              ? <img src={a.url} alt={a.filename} className="w-20 h-20 object-cover" />
              : <span className="flex items-center justify-center w-20 h-20 text-[10px] text-gray-500 px-1 text-center bg-gray-50">{a.filename}</span>}
          </a>
        ) : (
          <span key={i} className="inline-flex items-center gap-1 text-[10px] text-gray-500 border border-gray-200 rounded px-1.5 py-1">
            <Paperclip size={10} /> {a.filename}
          </span>
        )
      ))}
    </div>
  )
}

function KV({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex justify-between gap-2"><span className="text-gray-500">{k}</span><span className="text-gray-800 dark:text-gray-200 text-right">{v}</span></div>
}

function GuidelinesPanel({ guidelines, onChanged }: { guidelines: Guideline[]; onChanged: () => void }) {
  const [body, setBody] = useState('')
  async function add() {
    if (!body.trim()) return
    await fetch('/api/cs-beta/guidelines', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) })
    setBody(''); onChanged()
  }
  async function review(id: string, decision: 'APPROVED' | 'REJECTED') {
    await fetch(`/api/cs-beta/guidelines/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) })
    onChanged()
  }
  return (
    <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 space-y-3">
      <p className="text-sm text-gray-500">Approved guidelines are readable by Maximus. Proposed guidelines wait for an admin.</p>
      <div className="flex gap-2">
        <input value={body} onChange={e => setBody(e.target.value)} placeholder="Add an approved guideline"
          className="flex-1 rounded-md border border-gray-300 dark:border-gray-600 dark:bg-gray-800 px-2.5 py-1.5 text-xs" />
        <button onClick={add} className="h-8 px-3 rounded-md bg-amazon-blue text-white text-xs font-medium">Add</button>
      </div>
      <div className="space-y-2">
        {guidelines.map(g => (
          <div key={g.id} className="border border-gray-100 dark:border-gray-800 rounded-md p-2 text-xs">
            <div className="flex items-center gap-2 mb-1">
              <span className="font-semibold">{g.status}</span>
              <span className="text-gray-400">{g.proposedBy}</span>
              {g.status === 'PROPOSED' && (
                <span className="ml-auto flex gap-1">
                  <button onClick={() => review(g.id, 'APPROVED')} className="px-2 py-0.5 rounded bg-green-600 text-white">Approve</button>
                  <button onClick={() => review(g.id, 'REJECTED')} className="px-2 py-0.5 rounded border border-gray-300">Reject</button>
                </span>
              )}
            </div>
            <p className="text-gray-700 dark:text-gray-300 whitespace-pre-wrap">{g.body}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
